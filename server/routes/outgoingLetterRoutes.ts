import { Router } from 'express';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, lte, ne, or } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  classes,
  letterAttachments,
  letterheads,
  letterNumberSequences,
  letterTemplates,
  outgoingLetterRevisions,
  outgoingLetters,
  students,
  teachersStaff,
} from '../../src/db/schema.ts';
import type {
  Letterhead,
  LetterPageConfig,
  LetterSignerItem,
  LetterTableColumn,
  LetterTableConfig,
  LetterTableData,
  OutgoingLetter,
  PaperSizeOption,
} from '../../src/types.ts';
import { getClientIp, getSchoolSettingsMap, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { generateOutgoingLetterPdf, type OutgoingLetterPdfInput } from '../services/pdfService.ts';
import {
  formatLetterNumber,
  getJakartaDateISO,
  getJakartaNowISO,
  resolveAllowedClassScope,
  sanitizeOriginalFilename,
  sanitizeRichHtmlServer,
} from '../utils/domain.ts';
import {
  removeStoredFileIfExists,
  saveUploadedFileToDb,
  serveStoredFile,
  uploadOutgoingAttachment,
} from '../utils/upload.ts';

export const outgoingLetterRouter = Router();

function normalizePaperSize(raw: unknown): PaperSizeOption {
  const s = String(raw || '').trim();
  if (s.toUpperCase() === 'F4') return 'F4';
  if (s.toLowerCase() === 'legal') return 'Legal';
  if (s.toLowerCase() === 'custom') return 'Custom';
  return 'A4';
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sanitizeTableData(raw: unknown): LetterTableData | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = typeof raw === 'string' ? parseJsonSafe<Partial<LetterTableData>>(raw) : (raw as Partial<LetterTableData>);
  if (!parsed || typeof parsed !== 'object') return null;

  const enabled = Boolean(parsed.enabled);
  const rawCols = Array.isArray(parsed.columns) ? parsed.columns : [];
  const columns: LetterTableColumn[] = rawCols
    .filter((c): c is LetterTableColumn => Boolean(c && typeof c === 'object' && String(c.key || '').trim()))
    .slice(0, 12)
    .map((c) => ({
      key: String(c.key).trim().slice(0, 40),
      label: String(c.label || c.key).trim().slice(0, 80) || String(c.key),
      widthWeight: typeof c.widthWeight === 'number' && Number.isFinite(c.widthWeight) && c.widthWeight > 0 ? c.widthWeight : 1.5,
      widthPercent: typeof c.widthPercent === 'number' && Number.isFinite(c.widthPercent) && c.widthPercent > 0 ? c.widthPercent : undefined,
      align: c.align === 'center' || c.align === 'right' ? c.align : 'left',
      studentField: c.studentField,
    }));

  if (!enabled && columns.length === 0) return null;

  const rawRowCount = Number(parsed.rowCount ?? (Array.isArray(parsed.rows) ? parsed.rows.length : 5));
  const rowCount = Math.max(1, Math.min(60, Number.isFinite(rawRowCount) ? Math.round(rawRowCount) : 5));
  const inputRows = Array.isArray(parsed.rows) ? parsed.rows : [];
  const rows: Array<Record<string, string>> = Array.from({ length: rowCount }, (_, i) => {
    const src = inputRows[i];
    const cleanRow: Record<string, string> = {};
    for (const col of columns) {
      cleanRow[col.key] = src && typeof src === 'object' && src[col.key] !== undefined ? String(src[col.key] ?? '') : '';
    }
    return cleanRow;
  });

  return {
    enabled,
    rowCount,
    columns,
    rows,
    widthMode: parsed.widthMode === 'manual' ? 'manual' : 'auto',
    borderStyle:
      parsed.borderStyle === 'minimal' || parsed.borderStyle === 'none' ? parsed.borderStyle : 'solid',
    headerBgColor: typeof parsed.headerBgColor === 'string' ? parsed.headerBgColor.slice(0, 20) : '#F1F5F9',
    fontSizePt: typeof parsed.fontSizePt === 'number' ? Math.max(7.5, Math.min(12, parsed.fontSizePt)) : 9.5,
    rowPaddingPx: typeof parsed.rowPaddingPx === 'number' ? Math.max(2, Math.min(10, parsed.rowPaddingPx)) : 4,
    rowHeightPx: typeof parsed.rowHeightPx === 'number' ? Math.max(16, Math.min(48, parsed.rowHeightPx)) : 20,
    showRowNumbers: parsed.showRowNumbers !== false,
    mergedCells: Array.isArray(parsed.mergedCells) ? parsed.mergedCells.slice(0, 40) : [],
    cellStyles: parsed.cellStyles && typeof parsed.cellStyles === 'object' ? parsed.cellStyles : {},
  };
}

function getPeriodKey(letterDate: string, resetPeriod: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(letterDate);
  const year = match ? match[1] : getJakartaDateISO().slice(0, 4);
  const month = match ? match[2] : getJakartaDateISO().slice(5, 7);
  if (resetPeriod === 'monthly') return `${year}-${month}`;
  if (resetPeriod === 'never') return 'ALL';
  return year;
}

async function previewNextNumber(letterCode: string, letterDate: string): Promise<string> {
  const settings = await getSchoolSettingsMap();
  const pattern = settings.letter_number_pattern || '[NOMOR]/[KODE]/[BULAN]/[TAHUN]';
  const resetPeriod = settings.letter_reset_period || 'yearly';
  const code = letterCode || settings.letter_default_code || 'SDDK04';
  const periodKey = getPeriodKey(letterDate, resetPeriod);

  return safeDbQuery(async () => {
    const seqRows = await db
      .select({ lastNumber: letterNumberSequences.lastNumber })
      .from(letterNumberSequences)
      .where(and(eq(letterNumberSequences.code, code), eq(letterNumberSequences.periodKey, periodKey)))
      .limit(1);

    let nextSeq = (seqRows[0]?.lastNumber ?? 0) + 1;
    let candidate = formatLetterNumber({ sequenceNumber: nextSeq, pattern, code, dateISO: letterDate });
    while (true) {
      const dup = await db
        .select({ id: outgoingLetters.id })
        .from(outgoingLetters)
        .where(eq(outgoingLetters.letterNumber, candidate))
        .limit(1);
      if (dup.length === 0) break;
      nextSeq++;
      candidate = formatLetterNumber({ sequenceNumber: nextSeq, pattern, code, dateISO: letterDate });
    }
    return candidate;
  }, 'Gagal mempratinjau nomor surat berikutnya.');
}

async function allocateNextNumberAtomic(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  letterCode: string,
  letterDate: string,
  settings: Record<string, string>,
): Promise<string> {
  const pattern = settings.letter_number_pattern || '[NOMOR]/[KODE]/[BULAN]/[TAHUN]';
  const resetPeriod = settings.letter_reset_period || 'yearly';
  const code = letterCode || settings.letter_default_code || 'SDDK04';
  const periodKey = getPeriodKey(letterDate, resetPeriod);
  const now = getJakartaNowISO();

  const existingSeqRows = await tx
    .select({ id: letterNumberSequences.id, lastNumber: letterNumberSequences.lastNumber })
    .from(letterNumberSequences)
    .where(and(eq(letterNumberSequences.code, code), eq(letterNumberSequences.periodKey, periodKey)))
    .limit(1);

  const existingSeq = existingSeqRows[0];
  let nextSeq = (existingSeq?.lastNumber ?? 0) + 1;
  let candidate = formatLetterNumber({ sequenceNumber: nextSeq, pattern, code, dateISO: letterDate });

  while (true) {
    const dup = await tx
      .select({ id: outgoingLetters.id })
      .from(outgoingLetters)
      .where(eq(outgoingLetters.letterNumber, candidate))
      .limit(1);
    if (dup.length === 0) break;
    nextSeq++;
    candidate = formatLetterNumber({ sequenceNumber: nextSeq, pattern, code, dateISO: letterDate });
  }

  if (existingSeq) {
    await tx
      .update(letterNumberSequences)
      .set({ lastNumber: nextSeq, updatedAt: now })
      .where(eq(letterNumberSequences.id, existingSeq.id));
  } else {
    await tx.insert(letterNumberSequences).values({
      code,
      periodKey,
      lastNumber: nextSeq,
      updatedAt: now,
    });
  }

  return candidate;
}

function mapOutgoingRow(row: typeof outgoingLetters.$inferSelect) {
  return {
    id: row.id,
    letter_type: row.letterType,
    template_id: row.templateId,
    letterhead_id: row.letterheadId,
    layout_style: row.layoutStyle,
    paper_size: normalizePaperSize(row.paperSize),
    kop_first_page_only: row.kopFirstPageOnly,
    page_config: parseJsonSafe<LetterPageConfig>(row.pageConfigJson),
    signers: parseJsonSafe<LetterSignerItem[]>(row.signersJson),
    sp_meta: parseJsonSafe<OutgoingLetter['sp_meta']>(row.spMetaJson),
    letter_number: row.letterNumber,
    numbering_mode: row.numberingMode,
    letter_code: row.letterCode,
    nature: row.nature,
    attachment_text: row.attachmentText,
    subject: row.subject,
    letter_date: row.letterDate,
    recipient_name: row.recipientName,
    recipient_address: row.recipientAddress,
    opening_salutation: row.openingSalutation,
    body_html: row.bodyHtml,
    table_data: parseJsonSafe<LetterTableData>(row.tableData),
    closing_text: row.closingText,
    signer_name: row.signerName,
    signer_title: row.signerTitle,
    signer_nip: row.signerNip,
    cc_list: row.ccList,
    include_digital_signature: row.includeDigitalSignature,
    include_stamp: row.includeStamp,
    status: row.status,
    requires_approval: row.requiresApproval,
    approved_by: row.approvedBy,
    approved_at: row.approvedAt,
    issued_at: row.issuedAt,
    created_by: row.createdBy,
    created_by_name: row.createdByName,
    is_demo: row.isDemo,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapLetterheadRow(r: typeof letterheads.$inferSelect): Letterhead {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    is_default: r.isDefault,
    mode: r.mode === 'custom_image' ? 'custom_image' : 'template',
    line1: r.line1,
    line2: r.line2,
    line3: r.line3,
    address_line1: r.addressLine1,
    address_line2: r.addressLine2,
    postal_code: r.postalCode,
    phone: r.phone,
    email: r.email,
    show_npsn: r.showNpsn,
    show_postal_right: r.showPostalRight,
    left_logo_path: r.leftLogoPath,
    right_logo_path: r.rightLogoPath,
    show_right_logo: r.showRightLogo,
    custom_image_path: r.customImagePath,
    rule_style: r.ruleStyle === 'single' || r.ruleStyle === 'double' ? r.ruleStyle : 'triple',
    font_family: r.fontFamily === 'sans' ? 'sans' : 'times',
    config: parseJsonSafe<Letterhead['config']>(r.configJson) || {},
    is_active: r.isActive,
  };
}

outgoingLetterRouter.get('/templates', requireAuth, requirePermission('outgoing.view'), async (_req, res) => {
  try {
    const templates = await safeDbQuery(async () => {
      const rows = await db
        .select()
        .from(letterTemplates)
        .where(eq(letterTemplates.isActive, 1))
        .orderBy(asc(letterTemplates.id));
      return rows.map((t) => ({
        id: t.id,
        code: t.code,
        name: t.name,
        description: t.description,
        category: t.category === 'table' ? 'table' : t.category === 'sp' ? 'sp' : 'standard',
        layout_style: t.layoutStyle,
        default_paper_size: normalizePaperSize(t.defaultPaperSize),
        default_nature: t.defaultNature,
        default_opening: t.defaultOpening,
        default_body_html: t.defaultBodyHtml,
        default_closing: t.defaultClosing,
        table_config: parseJsonSafe<LetterTableConfig>(t.tableConfig),
        page_config: parseJsonSafe<Partial<LetterPageConfig>>(t.pageConfigJson),
        requires_headmaster_approval: t.requiresHeadmasterApproval,
        is_active: t.isActive,
        created_at: t.createdAt,
        updated_at: t.updatedAt,
      }));
    }, 'Gagal memuat template surat.');
    res.json({ templates });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/students-picker', requireAuth, requirePermission('outgoing.create'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const classIdParam = Number(req.query.class_id || 0);
    const scope = resolveAllowedClassScope(req.authUser!);

    if (scope.restricted && scope.allowedClassIds.length === 0) {
      res.json({ classes: [], students: [] });
      return;
    }

    const data = await safeDbQuery(async () => {
      const classRows = await db
        .select({ id: classes.id, name: classes.name, grade_level: classes.gradeLevel })
        .from(classes)
        .where(scope.restricted ? inArray(classes.id, scope.allowedClassIds) : undefined)
        .orderBy(asc(classes.gradeLevel), asc(classes.name));

      const conditions = [eq(students.status, 'Aktif')];
      if (scope.restricted) {
        conditions.push(inArray(students.classId, scope.allowedClassIds));
      }
      if (classIdParam) {
        conditions.push(eq(students.classId, classIdParam));
      }
      if (q) {
        const pat = `%${q}%`;
        conditions.push(or(ilike(students.fullName, pat), ilike(students.nis, pat), ilike(students.nisn, pat))!);
      }

      const studentRows = await db
        .select({
          id: students.id,
          nis: students.nis,
          nisn: students.nisn,
          full_name: students.fullName,
          gender: students.gender,
          birth_place: students.birthPlace,
          birth_date: students.birthDate,
          parent_name: students.parentName,
          father_name: students.fatherName,
          mother_name: students.motherName,
          guardian_name: students.guardianName,
          parent_phone: students.parentPhone,
          address: students.address,
          class_id: students.classId,
          class_name: classes.name,
        })
        .from(students)
        .leftJoin(classes, eq(students.classId, classes.id))
        .where(and(...conditions))
        .orderBy(asc(classes.gradeLevel), asc(classes.name), asc(students.fullName))
        .limit(200);

      return { classes: classRows, students: studentRows };
    }, 'Gagal memuat daftar siswa untuk surat.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/teachers-picker', requireAuth, requirePermission('outgoing.create'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const teachers = await safeDbQuery(async () => {
      const conds = [eq(teachersStaff.isActive, 1)];
      if (q) {
        const pat = `%${q}%`;
        conds.push(or(ilike(teachersStaff.fullName, pat), ilike(teachersStaff.nip, pat))!);
      }
      return db
        .select({
          id: teachersStaff.id,
          full_name: teachersStaff.fullName,
          nip: teachersStaff.nip,
          nuptk: teachersStaff.nuptk,
          nrk: teachersStaff.nrk,
          category: teachersStaff.category,
          position: teachersStaff.position,
          employment_status: teachersStaff.employmentStatus,
        })
        .from(teachersStaff)
        .where(and(...conds))
        .orderBy(asc(teachersStaff.fullName))
        .limit(200);
    }, 'Gagal memuat daftar guru & tendik untuk surat.');
    res.json({ teachers });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.put('/templates/:id', requireAuth, requirePermission('settings.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db
        .select({ id: letterTemplates.id, name: letterTemplates.name })
        .from(letterTemplates)
        .where(eq(letterTemplates.id, id))
        .limit(1);
      return rows[0];
    }, 'Gagal memeriksa template.');

    if (!existing) {
      res.status(404).json({ error: 'Template surat tidak ditemukan.' });
      return;
    }
    const {
      name,
      description,
      layout_style,
      default_paper_size,
      default_nature,
      default_opening,
      default_body_html,
      default_closing,
      requires_headmaster_approval,
    } = req.body ?? {};

    await safeDbQuery(async () => {
      await db
        .update(letterTemplates)
        .set({
          name: String(name || existing.name).trim(),
          description: description !== undefined ? String(description || '').trim() || null : undefined,
          layoutStyle: layout_style === 'centered_title' ? 'centered_title' : 'official_memo',
          defaultPaperSize: default_paper_size ? normalizePaperSize(default_paper_size) : undefined,
          defaultNature: String(default_nature || 'Biasa').trim(),
          defaultOpening: String(default_opening || '').trim(),
          defaultBodyHtml: sanitizeRichHtmlServer(String(default_body_html || '').trim()),
          defaultClosing: String(default_closing || '').trim(),
          requiresHeadmasterApproval: requires_headmaster_approval ? 1 : 0,
          updatedAt: getJakartaNowISO(),
        })
        .where(eq(letterTemplates.id, id));
    }, 'Gagal memperbarui template surat.');

    res.json({ ok: true, message: 'Template surat berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/next-number', requireAuth, requirePermission('outgoing.view'), async (req, res) => {
  try {
    const code = String(req.query.code || '').trim();
    const dateISO = String(req.query.date || getJakartaDateISO()).trim();
    const nextNumber = await previewNextNumber(code, dateISO);
    res.json({ next_number: nextNumber });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/number-history', requireAuth, requirePermission('outgoing.view'), async (_req, res) => {
  try {
    const history = await safeDbQuery(async () => {
      return db
        .select({
          id: outgoingLetters.id,
          letter_number: outgoingLetters.letterNumber,
          letter_type: outgoingLetters.letterType,
          subject: outgoingLetters.subject,
          letter_date: outgoingLetters.letterDate,
          status: outgoingLetters.status,
          numbering_mode: outgoingLetters.numberingMode,
          created_by_name: outgoingLetters.createdByName,
          created_at: outgoingLetters.createdAt,
        })
        .from(outgoingLetters)
        .where(and(isNotNull(outgoingLetters.letterNumber), ne(outgoingLetters.letterNumber, '')))
        .orderBy(desc(outgoingLetters.id))
        .limit(100);
    }, 'Gagal memuat riwayat penomoran surat.');
    res.json({ history });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/', requireAuth, requirePermission('outgoing.view'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const status = String(req.query.status || '').trim();
    const letterType = String(req.query.letter_type || '').trim();
    const category = String(req.query.category || '').trim();
    const startDate = String(req.query.start_date || '').trim();
    const endDate = String(req.query.end_date || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 15)));
    const offset = (page - 1) * limit;

    const conditions = [];
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          ilike(outgoingLetters.letterNumber, pat),
          ilike(outgoingLetters.subject, pat),
          ilike(outgoingLetters.recipientName, pat),
          ilike(outgoingLetters.letterType, pat),
        ),
      );
    }
    if (status) conditions.push(eq(outgoingLetters.status, status));
    if (letterType) conditions.push(eq(outgoingLetters.letterType, letterType));
    if (startDate) conditions.push(gte(outgoingLetters.letterDate, startDate));
    if (endDate) conditions.push(lte(outgoingLetters.letterDate, endDate));
    if (category === 'sp') {
      conditions.push(isNotNull(outgoingLetters.spMetaJson));
    } else if (category === 'table') {
      conditions.push(isNotNull(outgoingLetters.tableData));
    }

    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

    const data = await safeDbQuery(async () => {
      const [{ value: total }] = await db
        .select({ value: count() })
        .from(outgoingLetters)
        .where(whereExpr);

      const rows = await db
        .select()
        .from(outgoingLetters)
        .where(whereExpr)
        .orderBy(desc(outgoingLetters.id))
        .limit(limit)
        .offset(offset);

      return {
        items: rows.map(mapOutgoingRow),
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      };
    }, 'Gagal memuat daftar surat keluar.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/:id/revisions', requireAuth, requirePermission('outgoing.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const items = await safeDbQuery(async () => {
      return db
        .select({
          id: outgoingLetterRevisions.id,
          revision_number: outgoingLetterRevisions.revisionNumber,
          action_label: outgoingLetterRevisions.actionLabel,
          changed_by_name: outgoingLetterRevisions.changedByName,
          changed_at: outgoingLetterRevisions.changedAt,
        })
        .from(outgoingLetterRevisions)
        .where(eq(outgoingLetterRevisions.outgoingLetterId, id))
        .orderBy(desc(outgoingLetterRevisions.revisionNumber));
    }, 'Gagal memuat riwayat revisi surat.');
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/:id', requireAuth, requirePermission('outgoing.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const data = await safeDbQuery(async () => {
      const rows = await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1);
      if (!rows[0]) return null;
      const attachments = await db
        .select({
          id: letterAttachments.id,
          file_name: letterAttachments.fileName,
          mime_type: letterAttachments.mimeType,
          file_size: letterAttachments.fileSize,
          created_at: letterAttachments.createdAt,
        })
        .from(letterAttachments)
        .where(eq(letterAttachments.outgoingLetterId, id))
        .orderBy(desc(letterAttachments.id));
      return { letter: mapOutgoingRow(rows[0]), attachments };
    }, 'Gagal memuat detail surat keluar.');

    if (!data) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.post('/', requireAuth, requirePermission('outgoing.create'), async (req, res) => {
  try {
    const body = req.body ?? {};
    const subject = String(body.subject || '').trim();
    const letterType = String(body.letter_type || 'Surat Pemberitahuan').trim();
    const letterDate = String(body.letter_date || getJakartaDateISO()).trim();
    const numberingMode = body.numbering_mode === 'manual' ? 'manual' : 'auto';
    const letterCode = String(body.letter_code || 'SDDK04').trim();
    const manualNumber = String(body.letter_number || '').trim();
    const requestedStatus = String(body.status || 'Draft').trim();
    const requiresApproval = body.requires_approval !== undefined ? (body.requires_approval ? 1 : 0) : 1;

    if (!subject) {
      res.status(400).json({ error: 'Perihal / judul surat wajib diisi.' });
      return;
    }

    const canApprove = req.authUser!.roleCode === 'admin' || req.authUser!.permissions.includes('outgoing.approve');
    if (requiresApproval === 1 && ['Disetujui', 'Diterbitkan', 'Dikirim'].includes(requestedStatus) && !canApprove) {
      res.status(403).json({
        error:
          'Surat yang membutuhkan persetujuan kepala sekolah tidak dapat langsung diterbitkan oleh akun Anda. Simpan sebagai Draft atau ajukan persetujuan.',
      });
      return;
    }

    const settings = await getSchoolSettingsMap();
    const now = getJakartaNowISO();
    const cleanBodyHtml = sanitizeRichHtmlServer(String(body.body_html || '').trim());

    const outcome = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        let finalNumber: string | null = null;
        if (numberingMode === 'manual') {
          if (manualNumber) {
            const dup = await tx
              .select({ id: outgoingLetters.id })
              .from(outgoingLetters)
              .where(eq(outgoingLetters.letterNumber, manualNumber))
              .limit(1);
            if (dup.length > 0) {
              return { conflict: `Nomor surat "${manualNumber}" sudah digunakan.` } as const;
            }
            finalNumber = manualNumber;
          }
        } else if (requestedStatus !== 'Draft' || body.assign_number_now === true) {
          finalNumber = await allocateNextNumberAtomic(tx, letterCode, letterDate, settings);
        }

        const issuedAt = ['Diterbitkan', 'Dikirim'].includes(requestedStatus) ? now : null;
        const approvedAt = ['Disetujui', 'Diterbitkan', 'Dikirim'].includes(requestedStatus) && canApprove ? now : null;

        const parsedTable = sanitizeTableData(body.table_data);
        const pageConfigStr = body.page_config ? JSON.stringify(body.page_config) : null;
        const signersStr = Array.isArray(body.signers) ? JSON.stringify(body.signers) : null;
        const spMetaStr = body.sp_meta ? JSON.stringify(body.sp_meta) : null;

        const [inserted] = await tx
          .insert(outgoingLetters)
          .values({
            letterType,
            templateId: body.template_id ? Number(body.template_id) : null,
            letterheadId: body.letterhead_id ? Number(body.letterhead_id) : null,
            layoutStyle: body.layout_style === 'centered_title' ? 'centered_title' : 'official_memo',
            paperSize: normalizePaperSize(body.paper_size),
            kopFirstPageOnly: body.kop_first_page_only === false || body.kop_first_page_only === 0 ? 0 : 1,
            pageConfigJson: pageConfigStr,
            signersJson: signersStr,
            spMetaJson: spMetaStr,
            letterNumber: finalNumber,
            numberingMode,
            letterCode,
            nature: String(body.nature || 'Biasa').trim(),
            attachmentText: String(body.attachment_text || '-').trim(),
            subject,
            letterDate,
            recipientName: body.recipient_name ? String(body.recipient_name).trim() : null,
            recipientAddress: body.recipient_address ? String(body.recipient_address).trim() : null,
            openingSalutation: body.opening_salutation ? String(body.opening_salutation).trim() : null,
            bodyHtml: cleanBodyHtml,
            tableData: parsedTable ? JSON.stringify(parsedTable) : null,
            closingText: body.closing_text ? String(body.closing_text).trim() : null,
            signerName: String(body.signer_name || settings.signer_name || 'Sukaesih, S.Pd.').trim(),
            signerTitle: String(body.signer_title || settings.signer_title || 'Kepala SD Negeri Duri Kosambi 04 Pg').trim(),
            signerNip:
              body.signer_nip !== undefined
                ? String(body.signer_nip).trim() || null
                : settings.signer_nip || '197504081998032003',
            ccList: body.cc_list ? String(body.cc_list).trim() : null,
            includeDigitalSignature: body.include_digital_signature ? 1 : 0,
            includeStamp: body.include_stamp ? 1 : 0,
            status: requestedStatus,
            requiresApproval,
            approvedBy: approvedAt ? req.authUser!.id : null,
            approvedAt,
            issuedAt,
            createdBy: req.authUser!.id,
            createdByName: req.authUser!.fullName,
            updatedBy: req.authUser!.id,
            isDemo: 0,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: outgoingLetters.id });

        await tx.insert(outgoingLetterRevisions).values({
          outgoingLetterId: inserted.id,
          revisionNumber: 1,
          actionLabel: `Dibuat (${requestedStatus})`,
          snapshotJson: JSON.stringify({ subject, status: requestedStatus, letterNumber: finalNumber }),
          changedBy: req.authUser!.id,
          changedByName: req.authUser!.fullName,
          changedAt: now,
        });

        return { id: inserted.id, letterNumber: finalNumber } as const;
      });
    }, 'Gagal menyimpan surat keluar.');

    if ('conflict' in outcome) {
      res.status(409).json({ error: outcome.conflict });
      return;
    }

    await logActivity({
      user: req.authUser,
      action: `Membuat surat keluar (${requestedStatus})`,
      module: 'Surat Keluar',
      entityType: 'outgoing_letter',
      entityId: outcome.id,
      details: `${outcome.letterNumber || 'Draft'} - ${subject}`,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ id: outcome.id, letter_number: outcome.letterNumber, message: 'Surat keluar berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: `Gagal menyimpan surat keluar: ${(err as Error).message}` });
  }
});

outgoingLetterRouter.put('/:id', requireAuth, requirePermission('outgoing.create'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari surat keluar.');

    if (!existing) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }

    const body = req.body ?? {};
    const isAutosave = Boolean(body.is_autosave);
    const requestedStatus = String(body.status || existing.status).trim();
    const requiresApproval =
      body.requires_approval !== undefined ? (body.requires_approval ? 1 : 0) : existing.requiresApproval;
    const canApprove = req.authUser!.roleCode === 'admin' || req.authUser!.permissions.includes('outgoing.approve');

    if (requiresApproval === 1 && ['Disetujui', 'Diterbitkan', 'Dikirim'].includes(requestedStatus) && !canApprove) {
      res.status(403).json({
        error: 'Surat yang membutuhkan persetujuan kepala sekolah hanya dapat disetujui/diterbitkan oleh pejabat berwenang.',
      });
      return;
    }

    const settings = await getSchoolSettingsMap();
    const now = getJakartaNowISO();
    const letterDate = String(body.letter_date || existing.letterDate).trim();
    const letterCode = String(body.letter_code || existing.letterCode || 'SDDK04').trim();
    const numberingMode = body.numbering_mode === 'manual' ? 'manual' : 'auto';
    const wasIssued = ['Diterbitkan', 'Dikirim', 'Diarsipkan'].includes(String(existing.status));
    const nextSubject = String(body.subject || existing.subject).trim();
    const cleanBodyHtml =
      body.body_html !== undefined ? sanitizeRichHtmlServer(String(body.body_html).trim()) : existing.bodyHtml;

    const outcome = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        let finalNumber: string | null = existing.letterNumber;

        if (wasIssued && existing.letterNumber) {
          finalNumber = existing.letterNumber;
        } else if (numberingMode === 'manual') {
          const manualNum = String(body.letter_number ?? existing.letterNumber ?? '').trim();
          if (manualNum) {
            const dup = await tx
              .select({ id: outgoingLetters.id })
              .from(outgoingLetters)
              .where(and(eq(outgoingLetters.letterNumber, manualNum), ne(outgoingLetters.id, id)))
              .limit(1);
            if (dup.length > 0) {
              return { conflict: `Nomor surat "${manualNum}" sudah digunakan oleh surat lain.` } as const;
            }
            finalNumber = manualNum;
          } else {
            finalNumber = null;
          }
        } else if (!finalNumber && (requestedStatus !== 'Draft' || body.assign_number_now === true)) {
          finalNumber = await allocateNextNumberAtomic(tx, letterCode, letterDate, settings);
        }

        const issuedAt = existing.issuedAt || (['Diterbitkan', 'Dikirim'].includes(requestedStatus) ? now : null);
        const approvedAt =
          existing.approvedAt ||
          (['Disetujui', 'Diterbitkan', 'Dikirim'].includes(requestedStatus) && canApprove ? now : null);

        const nextTableData =
          body.table_data !== undefined
            ? (() => {
                const parsed = sanitizeTableData(body.table_data);
                return parsed ? JSON.stringify(parsed) : null;
              })()
            : existing.tableData;

        await tx
          .update(outgoingLetters)
          .set({
            letterType: String(body.letter_type || existing.letterType).trim(),
            templateId: body.template_id !== undefined ? (body.template_id ? Number(body.template_id) : null) : existing.templateId,
            letterheadId:
              body.letterhead_id !== undefined ? (body.letterhead_id ? Number(body.letterhead_id) : null) : existing.letterheadId,
            layoutStyle:
              body.layout_style === 'centered_title'
                ? 'centered_title'
                : String(body.layout_style || existing.layoutStyle),
            paperSize: body.paper_size !== undefined ? normalizePaperSize(body.paper_size) : existing.paperSize,
            kopFirstPageOnly:
              body.kop_first_page_only !== undefined
                ? body.kop_first_page_only === false || body.kop_first_page_only === 0
                  ? 0
                  : 1
                : existing.kopFirstPageOnly,
            pageConfigJson:
              body.page_config !== undefined ? (body.page_config ? JSON.stringify(body.page_config) : null) : existing.pageConfigJson,
            signersJson:
              body.signers !== undefined ? (Array.isArray(body.signers) ? JSON.stringify(body.signers) : null) : existing.signersJson,
            spMetaJson:
              body.sp_meta !== undefined ? (body.sp_meta ? JSON.stringify(body.sp_meta) : null) : existing.spMetaJson,
            letterNumber: finalNumber,
            numberingMode,
            letterCode,
            nature: String(body.nature ?? existing.nature ?? 'Biasa').trim(),
            attachmentText: String(body.attachment_text ?? existing.attachmentText ?? '-').trim(),
            subject: nextSubject,
            letterDate,
            recipientName:
              body.recipient_name !== undefined ? String(body.recipient_name || '').trim() || null : existing.recipientName,
            recipientAddress:
              body.recipient_address !== undefined
                ? String(body.recipient_address || '').trim() || null
                : existing.recipientAddress,
            openingSalutation:
              body.opening_salutation !== undefined
                ? String(body.opening_salutation || '').trim() || null
                : existing.openingSalutation,
            bodyHtml: cleanBodyHtml,
            tableData: nextTableData,
            closingText:
              body.closing_text !== undefined ? String(body.closing_text || '').trim() || null : existing.closingText,
            signerName: String(body.signer_name || existing.signerName).trim(),
            signerTitle: String(body.signer_title || existing.signerTitle).trim(),
            signerNip:
              body.signer_nip !== undefined ? String(body.signer_nip || '').trim() || null : existing.signerNip,
            ccList: body.cc_list !== undefined ? String(body.cc_list || '').trim() || null : existing.ccList,
            includeDigitalSignature:
              body.include_digital_signature !== undefined
                ? body.include_digital_signature
                  ? 1
                  : 0
                : existing.includeDigitalSignature,
            includeStamp: body.include_stamp !== undefined ? (body.include_stamp ? 1 : 0) : existing.includeStamp,
            status: requestedStatus,
            requiresApproval,
            approvedBy: existing.approvedBy ?? (approvedAt ? req.authUser!.id : null),
            approvedAt: existing.approvedAt ?? approvedAt,
            issuedAt: existing.issuedAt ?? issuedAt,
            updatedBy: req.authUser!.id,
            updatedAt: now,
          })
          .where(eq(outgoingLetters.id, id));

        if (!isAutosave) {
          const prevRevs = await tx
            .select({ rev: outgoingLetterRevisions.revisionNumber })
            .from(outgoingLetterRevisions)
            .where(eq(outgoingLetterRevisions.outgoingLetterId, id))
            .orderBy(desc(outgoingLetterRevisions.revisionNumber))
            .limit(1);
          const nextRev = (prevRevs[0]?.rev ?? 0) + 1;
          await tx.insert(outgoingLetterRevisions).values({
            outgoingLetterId: id,
            revisionNumber: nextRev,
            actionLabel: `Diperbarui (${requestedStatus})`,
            snapshotJson: JSON.stringify({ subject: nextSubject, status: requestedStatus, letterNumber: finalNumber }),
            changedBy: req.authUser!.id,
            changedByName: req.authUser!.fullName,
            changedAt: now,
          });
        }

        return { letterNumber: finalNumber } as const;
      });
    }, 'Gagal memperbarui surat keluar.');

    if ('conflict' in outcome) {
      res.status(409).json({ error: outcome.conflict });
      return;
    }

    if (!isAutosave) {
      await logActivity({
        user: req.authUser,
        action: `Memperbarui surat keluar (${requestedStatus})`,
        module: 'Surat Keluar',
        entityType: 'outgoing_letter',
        entityId: id,
        details: `${outcome.letterNumber || 'Draft'} - ${nextSubject}`,
        ipAddress: getClientIp(req),
      });
    }

    res.json({ ok: true, letter_number: outcome.letterNumber, updated_at: now, message: 'Surat keluar berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: `Gagal memperbarui surat: ${(err as Error).message}` });
  }
});

outgoingLetterRouter.post('/:id/copy', requireAuth, requirePermission('outgoing.create'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const src = await safeDbQuery(async () => {
      const rows = await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari surat sumber.');

    if (!src) {
      res.status(404).json({ error: 'Surat sumber tidak ditemukan.' });
      return;
    }

    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(outgoingLetters)
        .values({
          letterType: src.letterType,
          templateId: src.templateId,
          letterheadId: src.letterheadId,
          layoutStyle: src.layoutStyle,
          paperSize: src.paperSize,
          kopFirstPageOnly: src.kopFirstPageOnly,
          pageConfigJson: src.pageConfigJson,
          signersJson: src.signersJson,
          spMetaJson: src.spMetaJson,
          letterNumber: null,
          numberingMode: 'auto',
          letterCode: src.letterCode,
          nature: src.nature,
          attachmentText: src.attachmentText,
          subject: `${src.subject} (Salinan)`,
          letterDate: getJakartaDateISO(),
          recipientName: src.recipientName,
          recipientAddress: src.recipientAddress,
          openingSalutation: src.openingSalutation,
          bodyHtml: src.bodyHtml,
          tableData: src.tableData,
          closingText: src.closingText,
          signerName: src.signerName,
          signerTitle: src.signerTitle,
          signerNip: src.signerNip,
          ccList: src.ccList,
          includeDigitalSignature: src.includeDigitalSignature,
          includeStamp: src.includeStamp,
          status: 'Draft',
          requiresApproval: src.requiresApproval,
          createdBy: req.authUser!.id,
          createdByName: req.authUser!.fullName,
          updatedBy: req.authUser!.id,
          isDemo: 0,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: outgoingLetters.id });
      return row;
    }, 'Gagal membuat salinan surat.');

    await logActivity({
      user: req.authUser,
      action: `Membuat salinan surat keluar #${id}`,
      module: 'Surat Keluar',
      entityType: 'outgoing_letter',
      entityId: inserted.id,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ id: inserted.id, message: 'Salinan draft surat berhasil dibuat.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.post(
  '/:id/attachments',
  requireAuth,
  requirePermission('outgoing.create'),
  uploadOutgoingAttachment.single('file'),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Pilih berkas lampiran.' });
        return;
      }

      const existsLetter = await safeDbQuery(async () => {
        const rows = await db
          .select({ id: outgoingLetters.id })
          .from(outgoingLetters)
          .where(eq(outgoingLetters.id, id))
          .limit(1);
        return rows[0];
      }, 'Gagal memeriksa surat keluar.');

      if (!existsLetter) {
        res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
        return;
      }

      const saved = await saveUploadedFileToDb('outgoing', file);

      const inserted = await safeDbQuery(async () => {
        const [row] = await db
          .insert(letterAttachments)
          .values({
            outgoingLetterId: id,
            fileName: saved.safeName,
            storedPath: saved.storageKey,
            mimeType: saved.mimeType,
            fileSize: saved.fileSize,
            uploadedBy: req.authUser!.id,
            createdAt: getJakartaNowISO(),
          })
          .returning({ id: letterAttachments.id });
        return row;
      }, 'Gagal menyimpan lampiran surat.');

      res.status(201).json({ id: inserted.id, file_name: saved.safeName });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

outgoingLetterRouter.get('/attachments/:attId/file', requireAuth, requirePermission('outgoing.view'), async (req, res) => {
  try {
    const attId = Number(req.params.attId);
    const row = await safeDbQuery(async () => {
      const rows = await db
        .select({
          fileName: letterAttachments.fileName,
          storedPath: letterAttachments.storedPath,
          mimeType: letterAttachments.mimeType,
        })
        .from(letterAttachments)
        .where(eq(letterAttachments.id, attId))
        .limit(1);
      return rows[0];
    }, 'Gagal memuat lampiran.');

    if (!row) {
      res.status(404).json({ error: 'Lampiran tidak ditemukan.' });
      return;
    }
    await serveStoredFile(res, row.storedPath, row.fileName, row.mimeType, req.query.preview === '1');
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.get('/:id/pdf', requireAuth, requirePermission('outgoing.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = await safeDbQuery(async () => {
      const rows = await db.select().from(outgoingLetters).where(eq(outgoingLetters.id, id)).limit(1);
      return rows[0];
    }, 'Gagal memuat surat keluar untuk PDF.');

    if (!row) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }

    const letterheadRow = await safeDbQuery(async () => {
      if (row.letterheadId) {
        const lhRows = await db.select().from(letterheads).where(eq(letterheads.id, row.letterheadId)).limit(1);
        if (lhRows[0]) return mapLetterheadRow(lhRows[0]);
      }
      const defRows = await db.select().from(letterheads).where(eq(letterheads.isDefault, 1)).limit(1);
      return defRows[0] ? mapLetterheadRow(defRows[0]) : null;
    }, 'Gagal memuat profil kop surat.');

    const pdfInput: OutgoingLetterPdfInput = {
      id: row.id,
      letter_type: row.letterType,
      layout_style: row.layoutStyle,
      paper_size: normalizePaperSize(row.paperSize),
      kop_first_page_only: row.kopFirstPageOnly,
      letterhead: letterheadRow,
      page_config: parseJsonSafe<Partial<LetterPageConfig>>(row.pageConfigJson),
      signers: parseJsonSafe<LetterSignerItem[]>(row.signersJson),
      sp_meta: parseJsonSafe<OutgoingLetter['sp_meta']>(row.spMetaJson),
      letter_number: row.letterNumber,
      nature: row.nature,
      attachment_text: row.attachmentText,
      subject: row.subject,
      letter_date: row.letterDate,
      recipient_name: row.recipientName,
      recipient_address: row.recipientAddress,
      opening_salutation: row.openingSalutation,
      body_html: row.bodyHtml,
      table_data: parseJsonSafe<LetterTableData>(row.tableData),
      closing_text: row.closingText,
      signer_name: row.signerName,
      signer_title: row.signerTitle,
      signer_nip: row.signerNip,
      cc_list: row.ccList,
      include_digital_signature: row.includeDigitalSignature,
      include_stamp: row.includeStamp,
      status: row.status,
    };

    const settings = await getSchoolSettingsMap();
    const pdfBuffer = await generateOutgoingLetterPdf(pdfInput, settings);
    const safeName = sanitizeOriginalFilename(`${row.letterNumber || `surat-${id}`}-${row.subject}.pdf`);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.preview === '1' ? 'inline' : 'attachment'}; filename="${safeName}"`);
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

outgoingLetterRouter.delete('/:id', requireAuth, requirePermission('outgoing.delete'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db
        .select({ letterNumber: outgoingLetters.letterNumber, subject: outgoingLetters.subject })
        .from(outgoingLetters)
        .where(eq(outgoingLetters.id, id))
        .limit(1);
      return rows[0];
    }, 'Gagal mencari surat keluar.');

    if (!existing) {
      res.status(404).json({ error: 'Surat keluar tidak ditemukan.' });
      return;
    }

    const attachments = await safeDbQuery(async () => {
      return db
        .select({ storedPath: letterAttachments.storedPath })
        .from(letterAttachments)
        .where(eq(letterAttachments.outgoingLetterId, id));
    }, 'Gagal memeriksa lampiran surat keluar.');

    await safeDbQuery(async () => {
      await db.delete(outgoingLetters).where(eq(outgoingLetters.id, id));
    }, 'Gagal menghapus surat keluar.');

    for (const att of attachments) {
      await removeStoredFileIfExists(att.storedPath);
    }

    await logActivity({
      user: req.authUser,
      action: `Menghapus surat keluar ${existing.letterNumber || `#${id}`}`,
      module: 'Surat Keluar',
      entityType: 'outgoing_letter',
      entityId: id,
      details: existing.subject,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: 'Surat keluar berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
