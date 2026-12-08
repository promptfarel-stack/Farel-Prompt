import { Router } from 'express';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  classes,
  customAttendanceSheets,
  customAttendanceTemplates,
  students,
} from '../../src/db/schema.ts';
import type { CustomAttendanceColumn } from '../../src/types.ts';
import { getClientIp, getSchoolSettingsMap, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { buildCustomAttendanceExcelBuffer } from '../services/excelService.ts';
import { generateCustomAttendancePdf } from '../services/pdfService.ts';
import { getJakartaDateISO, getJakartaNowISO, sanitizeOriginalFilename } from '../utils/domain.ts';

export const customAttendanceRouter = Router();

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapTemplateRow(t: typeof customAttendanceTemplates.$inferSelect) {
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    activity_type: t.activityType,
    description: t.description,
    columns: parseJsonSafe<CustomAttendanceColumn[]>(t.columnsJson, []),
    default_row_height: t.defaultRowHeight,
    is_active: t.isActive,
  };
}

function mapSheetRow(s: typeof customAttendanceSheets.$inferSelect) {
  return {
    id: s.id,
    template_id: s.templateId,
    title: s.title,
    activity_type: s.activityType,
    activity_date: s.activityDate,
    location: s.location,
    subject_name: s.subjectName,
    examiner_name: s.examinerName,
    academic_year_id: s.academicYearId,
    semester: s.semester,
    class_ids: parseJsonSafe<number[]>(s.classIdsJson, []),
    columns: parseJsonSafe<CustomAttendanceColumn[]>(s.columnsJson, []),
    rows: parseJsonSafe<Array<Record<string, string>>>(s.rowsJson, []),
    notes: s.notes,
    created_by_name: s.createdByName,
    created_at: s.createdAt,
    updated_at: s.updatedAt,
  };
}

customAttendanceRouter.get('/templates', requireAuth, requirePermission('attendance.custom.view'), async (_req, res) => {
  try {
    const items = await safeDbQuery(async () => {
      const rows = await db
        .select()
        .from(customAttendanceTemplates)
        .where(eq(customAttendanceTemplates.isActive, 1))
        .orderBy(asc(customAttendanceTemplates.id));
      return rows.map(mapTemplateRow);
    }, 'Gagal memuat template daftar hadir khusus.');
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.post('/templates', requireAuth, requirePermission('attendance.custom.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const name = String(b.name || '').trim();
    const activityType = String(b.activity_type || 'Kegiatan').trim();
    const columns = Array.isArray(b.columns) ? b.columns : [];
    if (!name || columns.length === 0) {
      res.status(400).json({ error: 'Nama template dan minimal 1 kolom wajib diisi.' });
      return;
    }

    const code = String(b.code || `CUST_${Date.now()}`).trim().toUpperCase();
    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(customAttendanceTemplates)
        .values({
          code,
          name,
          activityType,
          description: b.description ? String(b.description).trim() : null,
          columnsJson: JSON.stringify(columns),
          defaultRowHeight: Math.max(18, Math.min(48, Number(b.default_row_height || 26))),
          isActive: 1,
          createdBy: req.authUser!.id,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return row;
    }, 'Gagal menyimpan template daftar hadir khusus.');

    res.status(201).json({ item: mapTemplateRow(inserted), message: 'Template daftar hadir khusus berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.get('/students-source', requireAuth, requirePermission('attendance.custom.view'), async (req, res) => {
  try {
    const rawIds = String(req.query.class_ids || '').trim();
    const classIds = rawIds
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);

    const rows = await safeDbQuery(async () => {
      const conds = [eq(students.status, 'Aktif')];
      if (classIds.length > 0) {
        conds.push(inArray(students.classId, classIds));
      }
      return db
        .select({
          id: students.id,
          nis: students.nis,
          nisn: students.nisn,
          full_name: students.fullName,
          gender: students.gender,
          class_id: students.classId,
          class_name: classes.name,
        })
        .from(students)
        .leftJoin(classes, eq(classes.id, students.classId))
        .where(and(...conds))
        .orderBy(asc(classes.gradeLevel), asc(classes.name), asc(students.fullName))
        .limit(400);
    }, 'Gagal memuat daftar siswa.');

    res.json({ students: rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.get('/sheets', requireAuth, requirePermission('attendance.custom.view'), async (_req, res) => {
  try {
    const items = await safeDbQuery(async () => {
      const rows = await db.select().from(customAttendanceSheets).orderBy(desc(customAttendanceSheets.id)).limit(100);
      return rows.map(mapSheetRow);
    }, 'Gagal memuat daftar hadir khusus.');
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.get('/sheets/:id', requireAuth, requirePermission('attendance.custom.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = await safeDbQuery(async () => {
      const rows = await db.select().from(customAttendanceSheets).where(eq(customAttendanceSheets.id, id)).limit(1);
      return rows[0] ? mapSheetRow(rows[0]) : null;
    }, 'Gagal memuat detail daftar hadir khusus.');
    if (!row) {
      res.status(404).json({ error: 'Daftar hadir khusus tidak ditemukan.' });
      return;
    }
    res.json({ item: row });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.post('/sheets', requireAuth, requirePermission('attendance.custom.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const title = String(b.title || '').trim();
    const activityType = String(b.activity_type || 'Ujian').trim();
    const activityDate = String(b.activity_date || getJakartaDateISO()).trim();
    const columns = Array.isArray(b.columns) ? b.columns : [];
    const rows = Array.isArray(b.rows) ? b.rows : [];
    const classIds = Array.isArray(b.class_ids) ? b.class_ids.map(Number).filter(Number.isFinite) : [];

    if (!title || columns.length === 0) {
      res.status(400).json({ error: 'Judul daftar hadir dan minimal 1 kolom tabel wajib diisi.' });
      return;
    }

    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(customAttendanceSheets)
        .values({
          templateId: b.template_id ? Number(b.template_id) : null,
          title,
          activityType,
          activityDate,
          location: b.location ? String(b.location).trim() : null,
          subjectName: b.subject_name ? String(b.subject_name).trim() : null,
          examinerName: b.examiner_name ? String(b.examiner_name).trim() : null,
          academicYearId: b.academic_year_id ? Number(b.academic_year_id) : null,
          semester: b.semester === 'Genap' ? 'Genap' : 'Ganjil',
          classIdsJson: JSON.stringify(classIds),
          columnsJson: JSON.stringify(columns),
          rowsJson: JSON.stringify(rows),
          notes: b.notes ? String(b.notes).trim() : null,
          createdBy: req.authUser!.id,
          createdByName: req.authUser!.fullName,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return row;
    }, 'Gagal menyimpan daftar hadir khusus.');

    await logActivity({
      user: req.authUser,
      action: `Membuat daftar hadir khusus "${title}" (${activityType})`,
      module: 'Daftar Hadir Khusus',
      entityType: 'custom_attendance_sheet',
      entityId: inserted.id,
      details: `${rows.length} baris peserta`,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ item: mapSheetRow(inserted), message: 'Daftar hadir khusus berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.put('/sheets/:id', requireAuth, requirePermission('attendance.custom.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(customAttendanceSheets).where(eq(customAttendanceSheets.id, id)).limit(1);
      return rows[0];
    }, 'Gagal memeriksa daftar hadir khusus.');

    if (!existing) {
      res.status(404).json({ error: 'Daftar hadir khusus tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    const now = getJakartaNowISO();
    const updated = await safeDbQuery(async () => {
      const [row] = await db
        .update(customAttendanceSheets)
        .set({
          title: String(b.title ?? existing.title).trim(),
          activityType: String(b.activity_type ?? existing.activityType).trim(),
          activityDate: String(b.activity_date ?? existing.activityDate).trim(),
          location: b.location !== undefined ? String(b.location || '').trim() || null : existing.location,
          subjectName: b.subject_name !== undefined ? String(b.subject_name || '').trim() || null : existing.subjectName,
          examinerName: b.examiner_name !== undefined ? String(b.examiner_name || '').trim() || null : existing.examinerName,
          semester: b.semester === 'Genap' ? 'Genap' : b.semester === 'Ganjil' ? 'Ganjil' : existing.semester,
          classIdsJson: Array.isArray(b.class_ids)
            ? JSON.stringify(b.class_ids.map(Number).filter(Number.isFinite))
            : existing.classIdsJson,
          columnsJson: Array.isArray(b.columns) ? JSON.stringify(b.columns) : existing.columnsJson,
          rowsJson: Array.isArray(b.rows) ? JSON.stringify(b.rows) : existing.rowsJson,
          notes: b.notes !== undefined ? String(b.notes || '').trim() || null : existing.notes,
          updatedAt: now,
        })
        .where(eq(customAttendanceSheets.id, id))
        .returning();
      return row;
    }, 'Gagal memperbarui daftar hadir khusus.');

    await logActivity({
      user: req.authUser,
      action: `Memperbarui daftar hadir khusus "${updated.title}"`,
      module: 'Daftar Hadir Khusus',
      entityType: 'custom_attendance_sheet',
      entityId: id,
      ipAddress: getClientIp(req),
    });

    res.json({ item: mapSheetRow(updated), message: 'Daftar hadir khusus berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.delete('/sheets/:id', requireAuth, requirePermission('attendance.custom.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    await safeDbQuery(async () => {
      await db.delete(customAttendanceSheets).where(eq(customAttendanceSheets.id, id));
    }, 'Gagal menghapus daftar hadir khusus.');
    res.json({ ok: true, message: 'Daftar hadir khusus berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.get('/sheets/:id/export-excel', requireAuth, requirePermission('attendance.custom.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const sheet = await safeDbQuery(async () => {
      const rows = await db.select().from(customAttendanceSheets).where(eq(customAttendanceSheets.id, id)).limit(1);
      return rows[0] ? mapSheetRow(rows[0]) : null;
    }, 'Gagal memuat daftar hadir khusus.');

    if (!sheet) {
      res.status(404).json({ error: 'Daftar hadir khusus tidak ditemukan.' });
      return;
    }

    const settings = await getSchoolSettingsMap();
    const buf = await buildCustomAttendanceExcelBuffer({ sheet, settings });
    const safeName = sanitizeOriginalFilename(`${sheet.title}.xlsx`);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

customAttendanceRouter.get('/sheets/:id/export-pdf', requireAuth, requirePermission('attendance.custom.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const sheet = await safeDbQuery(async () => {
      const rows = await db.select().from(customAttendanceSheets).where(eq(customAttendanceSheets.id, id)).limit(1);
      return rows[0] ? mapSheetRow(rows[0]) : null;
    }, 'Gagal memuat daftar hadir khusus.');

    if (!sheet) {
      res.status(404).json({ error: 'Daftar hadir khusus tidak ditemukan.' });
      return;
    }

    const settings = await getSchoolSettingsMap();
    const buf = await generateCustomAttendancePdf(sheet, settings);
    const safeName = sanitizeOriginalFilename(`${sheet.title}.pdf`);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.preview === '1' ? 'inline' : 'attachment'}; filename="${safeName}"`);
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
