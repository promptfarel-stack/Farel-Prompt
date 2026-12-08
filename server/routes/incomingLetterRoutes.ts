import { Router } from 'express';
import { and, count, desc, eq, gte, ilike, like, lte, or } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import { incomingLetterHistory, incomingLetters } from '../../src/db/schema.ts';
import { getClientIp, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { getJakartaDateISO, getJakartaDateParts, getJakartaNowISO } from '../utils/domain.ts';
import {
  removeStoredFileIfExists,
  saveUploadedFileToDb,
  serveStoredFile,
  uploadIncomingFile,
} from '../utils/upload.ts';

export const incomingLetterRouter = Router();

async function nextAgendaNumber(): Promise<string> {
  const { year } = getJakartaDateParts();
  const prefix = `SM-${year}-`;
  return safeDbQuery(async () => {
    const existing = await db
      .select({ agendaNumber: incomingLetters.agendaNumber })
      .from(incomingLetters)
      .where(like(incomingLetters.agendaNumber, `${prefix}%`));

    let maxNum = existing.length;
    for (const row of existing) {
      const tail = row.agendaNumber.slice(prefix.length);
      const parsed = Number(tail);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
    return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
  }, 'Gagal menghasilkan nomor agenda.');
}

incomingLetterRouter.get('/next-agenda', requireAuth, requirePermission('incoming.view'), async (_req, res) => {
  try {
    const agendaNumber = await nextAgendaNumber();
    res.json({ agenda_number: agendaNumber });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

incomingLetterRouter.get('/', requireAuth, requirePermission('incoming.view'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const status = String(req.query.status || '').trim();
    const dateFrom = String(req.query.date_from || '').trim();
    const dateTo = String(req.query.date_to || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 15)));
    const offset = (page - 1) * limit;

    const conditions = [];
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          ilike(incomingLetters.agendaNumber, pat),
          ilike(incomingLetters.letterNumber, pat),
          ilike(incomingLetters.origin, pat),
          ilike(incomingLetters.sender, pat),
          ilike(incomingLetters.subject, pat),
        ),
      );
    }
    if (status) conditions.push(eq(incomingLetters.status, status));
    if (dateFrom) conditions.push(gte(incomingLetters.receivedDate, dateFrom));
    if (dateTo) conditions.push(lte(incomingLetters.receivedDate, dateTo));

    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

    const data = await safeDbQuery(async () => {
      const [{ value: total }] = await db
        .select({ value: count() })
        .from(incomingLetters)
        .where(whereExpr);

      const items = await db
        .select({
          id: incomingLetters.id,
          agenda_number: incomingLetters.agendaNumber,
          letter_number: incomingLetters.letterNumber,
          letter_date: incomingLetters.letterDate,
          received_date: incomingLetters.receivedDate,
          origin: incomingLetters.origin,
          sender: incomingLetters.sender,
          subject: incomingLetters.subject,
          category: incomingLetters.category,
          summary: incomingLetters.summary,
          recipient: incomingLetters.recipient,
          follow_up_notes: incomingLetters.followUpNotes,
          status: incomingLetters.status,
          file_name: incomingLetters.fileName,
          stored_path: incomingLetters.storedPath,
          mime_type: incomingLetters.mimeType,
          file_size: incomingLetters.fileSize,
          created_by: incomingLetters.createdBy,
          created_at: incomingLetters.createdAt,
          updated_at: incomingLetters.updatedAt,
        })
        .from(incomingLetters)
        .where(whereExpr)
        .orderBy(desc(incomingLetters.receivedDate), desc(incomingLetters.id))
        .limit(limit)
        .offset(offset);

      return {
        items,
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      };
    }, 'Gagal memuat daftar surat masuk.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

incomingLetterRouter.post(
  '/',
  requireAuth,
  requirePermission('incoming.manage'),
  uploadIncomingFile.single('file'),
  async (req, res) => {
    try {
      const body = req.body ?? {};
      const agendaNumber = String(body.agenda_number || (await nextAgendaNumber())).trim();
      const letterNumber = String(body.letter_number || '').trim();
      const letterDate = String(body.letter_date || getJakartaDateISO()).trim();
      const receivedDate = String(body.received_date || getJakartaDateISO()).trim();
      const origin = String(body.origin || '').trim();
      const sender = String(body.sender || '').trim();
      const subject = String(body.subject || '').trim();
      const category = String(body.category || 'Umum').trim();
      const summary = String(body.summary || '').trim();
      const recipient = String(body.recipient || '').trim();
      const followUpNotes = String(body.follow_up_notes || '').trim();
      const status = String(body.status || 'Baru diterima').trim();

      if (!agendaNumber || !letterNumber || !origin || !sender || !subject) {
        res.status(400).json({ error: 'Nomor agenda, nomor surat, asal surat, pengirim, dan perihal wajib diisi.' });
        return;
      }

      const dup = await safeDbQuery(async () => {
        return db
          .select({ id: incomingLetters.id })
          .from(incomingLetters)
          .where(eq(incomingLetters.agendaNumber, agendaNumber))
          .limit(1);
      }, 'Gagal memeriksa nomor agenda.');

      if (dup.length > 0) {
        res.status(409).json({ error: `Nomor agenda ${agendaNumber} sudah digunakan.` });
        return;
      }

      const savedFile = req.file ? await saveUploadedFileToDb('incoming', req.file) : null;
      const now = getJakartaNowISO();

      const inserted = await safeDbQuery(async () => {
        return db.transaction(async (tx) => {
          const [row] = await tx
            .insert(incomingLetters)
            .values({
              agendaNumber,
              letterNumber,
              letterDate,
              receivedDate,
              origin,
              sender,
              subject,
              category,
              summary: summary || null,
              recipient: recipient || null,
              followUpNotes: followUpNotes || null,
              status,
              fileName: savedFile ? savedFile.safeName : null,
              storedPath: savedFile ? savedFile.storageKey : null,
              mimeType: savedFile ? savedFile.mimeType : null,
              fileSize: savedFile ? savedFile.fileSize : null,
              createdBy: req.authUser!.id,
              isDemo: 0,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: incomingLetters.id });

          await tx.insert(incomingLetterHistory).values({
            incomingLetterId: row.id,
            action: 'Mencatat surat masuk baru',
            oldStatus: null,
            newStatus: status,
            notes: followUpNotes || subject,
            changedBy: req.authUser!.id,
            changedByName: req.authUser!.fullName,
            changedAt: now,
          });

          return row;
        });
      }, 'Gagal menyimpan surat masuk.');

      await logActivity({
        user: req.authUser,
        action: `Mencatat surat masuk ${agendaNumber}`,
        module: 'Surat Masuk',
        entityType: 'incoming_letter',
        entityId: inserted.id,
        details: `${letterNumber} - ${subject}`,
        ipAddress: getClientIp(req),
      });

      res.status(201).json({ id: inserted.id, agenda_number: agendaNumber, message: 'Surat masuk berhasil dicatat.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

incomingLetterRouter.put(
  '/:id',
  requireAuth,
  requirePermission('incoming.manage'),
  uploadIncomingFile.single('file'),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await safeDbQuery(async () => {
        const rows = await db.select().from(incomingLetters).where(eq(incomingLetters.id, id)).limit(1);
        return rows[0];
      }, 'Gagal mencari surat masuk.');

      if (!existing) {
        res.status(404).json({ error: 'Surat masuk tidak ditemukan.' });
        return;
      }

      const body = req.body ?? {};
      const letterNumber = String(body.letter_number || existing.letterNumber).trim();
      const letterDate = String(body.letter_date || existing.letterDate).trim();
      const receivedDate = String(body.received_date || existing.receivedDate).trim();
      const origin = String(body.origin || existing.origin).trim();
      const sender = String(body.sender || existing.sender).trim();
      const subject = String(body.subject || existing.subject).trim();
      const category = String(body.category || existing.category).trim();
      const summary = String(body.summary ?? existing.summary ?? '').trim();
      const recipient = String(body.recipient ?? existing.recipient ?? '').trim();
      const followUpNotes = String(body.follow_up_notes ?? existing.followUpNotes ?? '').trim();
      const newStatus = String(body.status || existing.status).trim();
      const now = getJakartaNowISO();

      let fileName = existing.fileName;
      let storedPath = existing.storedPath;
      let mimeType = existing.mimeType;
      let fileSize = existing.fileSize;
      const oldStoredPath = existing.storedPath;

      if (req.file) {
        const saved = await saveUploadedFileToDb('incoming', req.file);
        fileName = saved.safeName;
        storedPath = saved.storageKey;
        mimeType = saved.mimeType;
        fileSize = saved.fileSize;
      }

      await safeDbQuery(async () => {
        await db.transaction(async (tx) => {
          await tx
            .update(incomingLetters)
            .set({
              letterNumber,
              letterDate,
              receivedDate,
              origin,
              sender,
              subject,
              category,
              summary: summary || null,
              recipient: recipient || null,
              followUpNotes: followUpNotes || null,
              status: newStatus,
              fileName,
              storedPath,
              mimeType,
              fileSize,
              updatedAt: now,
            })
            .where(eq(incomingLetters.id, id));

          await tx.insert(incomingLetterHistory).values({
            incomingLetterId: id,
            action: existing.status !== newStatus ? `Mengubah status menjadi ${newStatus}` : 'Memperbarui data surat masuk',
            oldStatus: existing.status,
            newStatus,
            notes: followUpNotes || subject,
            changedBy: req.authUser!.id,
            changedByName: req.authUser!.fullName,
            changedAt: now,
          });
        });
      }, 'Gagal memperbarui surat masuk.');

      if (req.file && oldStoredPath) {
        await removeStoredFileIfExists(oldStoredPath);
      }

      await logActivity({
        user: req.authUser,
        action: `Memperbarui surat masuk ${existing.agendaNumber}`,
        module: 'Surat Masuk',
        entityType: 'incoming_letter',
        entityId: id,
        details: `Status: ${newStatus}`,
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true, message: 'Surat masuk berhasil diperbarui.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

incomingLetterRouter.get('/:id/history', requireAuth, requirePermission('incoming.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const history = await safeDbQuery(async () => {
      return db
        .select({
          id: incomingLetterHistory.id,
          incoming_letter_id: incomingLetterHistory.incomingLetterId,
          action: incomingLetterHistory.action,
          old_status: incomingLetterHistory.oldStatus,
          new_status: incomingLetterHistory.newStatus,
          notes: incomingLetterHistory.notes,
          changed_by: incomingLetterHistory.changedBy,
          changed_by_name: incomingLetterHistory.changedByName,
          changed_at: incomingLetterHistory.changedAt,
        })
        .from(incomingLetterHistory)
        .where(eq(incomingLetterHistory.incomingLetterId, id))
        .orderBy(desc(incomingLetterHistory.id));
    }, 'Gagal memuat riwayat surat masuk.');
    res.json({ history });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

incomingLetterRouter.get('/:id/file', requireAuth, requirePermission('incoming.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const inline = req.query.preview === '1';
    const row = await safeDbQuery(async () => {
      const rows = await db
        .select({
          fileName: incomingLetters.fileName,
          storedPath: incomingLetters.storedPath,
          mimeType: incomingLetters.mimeType,
        })
        .from(incomingLetters)
        .where(eq(incomingLetters.id, id))
        .limit(1);
      return rows[0];
    }, 'Gagal memuat lampiran surat masuk.');

    if (!row || !row.storedPath || !row.fileName) {
      res.status(404).json({ error: 'Lampiran surat masuk tidak tersedia.' });
      return;
    }
    await serveStoredFile(res, row.storedPath, row.fileName, row.mimeType || 'application/octet-stream', inline);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

incomingLetterRouter.delete('/:id', requireAuth, requirePermission('incoming.delete'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db
        .select({ agendaNumber: incomingLetters.agendaNumber, storedPath: incomingLetters.storedPath })
        .from(incomingLetters)
        .where(eq(incomingLetters.id, id))
        .limit(1);
      return rows[0];
    }, 'Gagal mencari surat masuk.');

    if (!existing) {
      res.status(404).json({ error: 'Surat masuk tidak ditemukan.' });
      return;
    }

    await safeDbQuery(async () => {
      await db.delete(incomingLetters).where(eq(incomingLetters.id, id));
    }, 'Gagal menghapus surat masuk.');

    await removeStoredFileIfExists(existing.storedPath);

    await logActivity({
      user: req.authUser,
      action: `Menghapus surat masuk ${existing.agendaNumber}`,
      module: 'Surat Masuk',
      entityType: 'incoming_letter',
      entityId: id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: 'Surat masuk berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
