import path from 'node:path';
import { Router } from 'express';
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  archiveCategories,
  archives,
  archiveTagRelations,
  archiveTags,
} from '../../src/db/schema.ts';
import { getClientIp, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { getJakartaDateISO, getJakartaNowISO, sanitizeOriginalFilename } from '../utils/domain.ts';
import {
  removeStoredFileIfExists,
  saveUploadedFileToDb,
  serveStoredFile,
  uploadArchiveFiles,
} from '../utils/upload.ts';

export const archiveRouter = Router();

async function syncArchiveTags(archiveId: number, rawTags: string | string[] | undefined): Promise<void> {
  await safeDbQuery(async () => {
    await db.delete(archiveTagRelations).where(eq(archiveTagRelations.archiveId, archiveId));
    const tagList = Array.isArray(rawTags)
      ? rawTags
      : String(rawTags || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);

    const uniqueTags = Array.from(new Set(tagList.map((t) => t.toLowerCase()))).slice(0, 15);
    if (uniqueTags.length === 0) return;

    await db
      .insert(archiveTags)
      .values(uniqueTags.map((name) => ({ name })))
      .onConflictDoNothing();

    const tagRows = await db
      .select({ id: archiveTags.id })
      .from(archiveTags)
      .where(inArray(archiveTags.name, uniqueTags));

    if (tagRows.length > 0) {
      await db
        .insert(archiveTagRelations)
        .values(tagRows.map((t) => ({ archiveId, tagId: t.id })))
        .onConflictDoNothing();
    }
  }, 'Gagal menyinkronkan tag arsip.');
}

archiveRouter.get('/categories', requireAuth, requirePermission('archives.view'), async (_req, res) => {
  try {
    const categories = await safeDbQuery(async () => {
      return db
        .select({
          id: archiveCategories.id,
          name: archiveCategories.name,
          description: archiveCategories.description,
        })
        .from(archiveCategories)
        .orderBy(asc(archiveCategories.name));
    }, 'Gagal memuat kategori arsip.');
    res.json({ categories });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

archiveRouter.post('/categories', requireAuth, requirePermission('archives.manage'), async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Nama kategori wajib diisi.' });
      return;
    }

    const dup = await safeDbQuery(async () => {
      return db
        .select({ id: archiveCategories.id })
        .from(archiveCategories)
        .where(sql`lower(${archiveCategories.name}) = ${name.toLowerCase()}`)
        .limit(1);
    }, 'Gagal memeriksa kategori.');

    if (dup.length > 0) {
      res.status(409).json({ error: 'Kategori dengan nama tersebut sudah ada.' });
      return;
    }

    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(archiveCategories)
        .values({
          name,
          description: description || null,
          createdAt: getJakartaNowISO(),
        })
        .returning({ id: archiveCategories.id });
      return row;
    }, 'Gagal menambah kategori arsip.');

    await logActivity({
      user: req.authUser,
      action: `Menambah kategori arsip "${name}"`,
      module: 'Manajemen Arsip',
      entityType: 'archive_category',
      entityId: inserted.id,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ id: inserted.id, name, description });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

archiveRouter.get('/', requireAuth, requirePermission('archives.view'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
    const fileType = String(req.query.file_type || '').trim().toLowerCase();
    const dateFrom = String(req.query.date_from || '').trim();
    const dateTo = String(req.query.date_to || '').trim();
    const sort = String(req.query.sort || 'newest');
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 12)));
    const offset = (page - 1) * limit;

    const conditions = [];
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          ilike(archives.title, pat),
          ilike(archives.documentNumber, pat),
          ilike(archives.uploadedByName, pat),
          ilike(archiveCategories.name, pat),
          exists(
            db
              .select({ n: sql`1` })
              .from(archiveTagRelations)
              .innerJoin(archiveTags, eq(archiveTags.id, archiveTagRelations.tagId))
              .where(and(eq(archiveTagRelations.archiveId, archives.id), ilike(archiveTags.name, pat))),
          ),
        ),
      );
    }
    if (categoryId) {
      conditions.push(eq(archives.categoryId, categoryId));
    }
    if (fileType === 'pdf') {
      conditions.push(ilike(archives.fileName, '%.pdf'));
    } else if (fileType === 'image') {
      conditions.push(
        or(ilike(archives.fileName, '%.jpg'), ilike(archives.fileName, '%.jpeg'), ilike(archives.fileName, '%.png')),
      );
    } else if (fileType === 'word') {
      conditions.push(or(ilike(archives.fileName, '%.doc'), ilike(archives.fileName, '%.docx')));
    } else if (fileType === 'excel') {
      conditions.push(or(ilike(archives.fileName, '%.xls'), ilike(archives.fileName, '%.xlsx')));
    }

    const effectiveDateExpr = sql<string>`COALESCE(${archives.documentDate}, substr(${archives.createdAt}, 1, 10))`;
    if (dateFrom) {
      conditions.push(gte(effectiveDateExpr, dateFrom));
    }
    if (dateTo) {
      conditions.push(lte(effectiveDateExpr, dateTo));
    }

    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

    let orderExpr = desc(archives.id);
    if (sort === 'oldest') orderExpr = asc(archives.id);
    else if (sort === 'title_asc') orderExpr = asc(archives.title);
    else if (sort === 'doc_date_desc') orderExpr = desc(effectiveDateExpr);

    const result = await safeDbQuery(async () => {
      const [{ value: total }] = await db
        .select({ value: count() })
        .from(archives)
        .leftJoin(archiveCategories, eq(archiveCategories.id, archives.categoryId))
        .where(whereExpr);

      const rows = await db
        .select({
          id: archives.id,
          title: archives.title,
          document_number: archives.documentNumber,
          category_id: archives.categoryId,
          category_name: archiveCategories.name,
          subcategory: archives.subcategory,
          document_date: archives.documentDate,
          description: archives.description,
          file_name: archives.fileName,
          stored_path: archives.storedPath,
          mime_type: archives.mimeType,
          file_size: archives.fileSize,
          uploaded_by: archives.uploadedBy,
          uploaded_by_name: archives.uploadedByName,
          created_at: archives.createdAt,
          updated_at: archives.updatedAt,
        })
        .from(archives)
        .leftJoin(archiveCategories, eq(archiveCategories.id, archives.categoryId))
        .where(whereExpr)
        .orderBy(orderExpr)
        .limit(limit)
        .offset(offset);

      const tagMap = new Map<number, string[]>();
      if (rows.length > 0) {
        const tagRows = await db
          .select({
            archiveId: archiveTagRelations.archiveId,
            tagName: archiveTags.name,
          })
          .from(archiveTagRelations)
          .innerJoin(archiveTags, eq(archiveTags.id, archiveTagRelations.tagId))
          .where(inArray(archiveTagRelations.archiveId, rows.map((r) => r.id)));

        for (const tr of tagRows) {
          const list = tagMap.get(tr.archiveId) || [];
          list.push(tr.tagName);
          tagMap.set(tr.archiveId, list);
        }
      }

      return {
        items: rows.map((r) => ({
          ...r,
          tags: tagMap.get(r.id) || [],
        })),
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      };
    }, 'Gagal memuat daftar arsip.');

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

archiveRouter.post(
  '/',
  requireAuth,
  requirePermission('archives.manage'),
  uploadArchiveFiles.array('files', 10),
  async (req, res) => {
    try {
      const files = (req.files as Express.Multer.File[] | undefined) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Pilih minimal satu berkas untuk diunggah.' });
        return;
      }

      const baseTitle = String(req.body?.title || '').trim();
      const documentNumber = String(req.body?.document_number || '').trim();
      const categoryId = req.body?.category_id ? Number(req.body.category_id) : null;
      const subcategory = String(req.body?.subcategory || '').trim();
      const documentDate = String(req.body?.document_date || getJakartaDateISO()).trim();
      const description = String(req.body?.description || '').trim();
      const tags = req.body?.tags;

      const now = getJakartaNowISO();
      const createdIds: number[] = [];

      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const safeName = sanitizeOriginalFilename(f.originalname);
        const title =
          files.length === 1 && baseTitle
            ? baseTitle
            : baseTitle
              ? `${baseTitle} (${path.parse(safeName).name})`
              : path.parse(safeName).name;

        const savedFile = await saveUploadedFileToDb('archives', f);

        const inserted = await safeDbQuery(async () => {
          const [row] = await db
            .insert(archives)
            .values({
              title,
              documentNumber: documentNumber || null,
              categoryId: categoryId || null,
              subcategory: subcategory || null,
              documentDate: documentDate || null,
              description: description || null,
              fileName: savedFile.safeName,
              storedPath: savedFile.storageKey,
              mimeType: savedFile.mimeType,
              fileSize: savedFile.fileSize,
              uploadedBy: req.authUser!.id,
              uploadedByName: req.authUser!.fullName,
              isDemo: 0,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: archives.id });
          return row;
        }, 'Gagal menyimpan dokumen arsip.');

        await syncArchiveTags(inserted.id, tags);
        createdIds.push(inserted.id);
      }

      await logActivity({
        user: req.authUser,
        action: `Mengunggah ${createdIds.length} dokumen arsip`,
        module: 'Manajemen Arsip',
        entityType: 'archive',
        entityId: createdIds.join(','),
        details: baseTitle || files.map((f) => f.originalname).join(', '),
        ipAddress: getClientIp(req),
      });

      res.status(201).json({ ids: createdIds, message: `${createdIds.length} arsip berhasil diunggah.` });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

archiveRouter.put('/:id', requireAuth, requirePermission('archives.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select({ id: archives.id }).from(archives).where(eq(archives.id, id)).limit(1);
      return rows[0];
    }, 'Gagal memeriksa arsip.');

    if (!existing) {
      res.status(404).json({ error: 'Arsip tidak ditemukan.' });
      return;
    }

    const title = String(req.body?.title || '').trim();
    if (!title) {
      res.status(400).json({ error: 'Judul arsip wajib diisi.' });
      return;
    }

    await safeDbQuery(async () => {
      await db
        .update(archives)
        .set({
          title,
          documentNumber: req.body?.document_number ? String(req.body.document_number).trim() : null,
          categoryId: req.body?.category_id ? Number(req.body.category_id) : null,
          subcategory: req.body?.subcategory ? String(req.body.subcategory).trim() : null,
          documentDate: req.body?.document_date ? String(req.body.document_date).trim() : null,
          description: req.body?.description ? String(req.body.description).trim() : null,
          updatedAt: getJakartaNowISO(),
        })
        .where(eq(archives.id, id));
    }, 'Gagal memperbarui informasi arsip.');

    await syncArchiveTags(id, req.body?.tags);

    await logActivity({
      user: req.authUser,
      action: `Memperbarui informasi arsip "${title}"`,
      module: 'Manajemen Arsip',
      entityType: 'archive',
      entityId: id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, message: 'Informasi arsip berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

archiveRouter.post(
  '/:id/replace-file',
  requireAuth,
  requirePermission('archives.manage'),
  uploadArchiveFiles.single('file'),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Pilih berkas pengganti.' });
        return;
      }

      const existing = await safeDbQuery(async () => {
        const rows = await db
          .select({ storedPath: archives.storedPath, title: archives.title })
          .from(archives)
          .where(eq(archives.id, id))
          .limit(1);
        return rows[0];
      }, 'Gagal memeriksa arsip.');

      if (!existing) {
        res.status(404).json({ error: 'Arsip tidak ditemukan.' });
        return;
      }

      const savedFile = await saveUploadedFileToDb('archives', file);

      await safeDbQuery(async () => {
        await db
          .update(archives)
          .set({
            fileName: savedFile.safeName,
            storedPath: savedFile.storageKey,
            mimeType: savedFile.mimeType,
            fileSize: savedFile.fileSize,
            updatedAt: getJakartaNowISO(),
          })
          .where(eq(archives.id, id));
      }, 'Gagal mengganti file arsip.');

      await removeStoredFileIfExists(existing.storedPath);

      await logActivity({
        user: req.authUser,
        action: `Mengganti file arsip "${existing.title}"`,
        module: 'Manajemen Arsip',
        entityType: 'archive',
        entityId: id,
        details: savedFile.safeName,
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true, message: 'File arsip berhasil diganti.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

archiveRouter.get('/:id/file', requireAuth, requirePermission('archives.view'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const inline = req.query.preview === '1';
    const row = await safeDbQuery(async () => {
      const rows = await db
        .select({
          fileName: archives.fileName,
          storedPath: archives.storedPath,
          mimeType: archives.mimeType,
        })
        .from(archives)
        .where(eq(archives.id, id))
        .limit(1);
      return rows[0];
    }, 'Gagal memuat berkas arsip.');

    if (!row) {
      res.status(404).json({ error: 'Arsip tidak ditemukan.' });
      return;
    }
    await serveStoredFile(res, row.storedPath, row.fileName, row.mimeType, inline);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

archiveRouter.delete('/:id', requireAuth, requirePermission('archives.delete'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db
        .select({ title: archives.title, storedPath: archives.storedPath })
        .from(archives)
        .where(eq(archives.id, id))
        .limit(1);
      return rows[0];
    }, 'Gagal mencari arsip.');

    if (!existing) {
      res.status(404).json({ error: 'Arsip tidak ditemukan.' });
      return;
    }

    await safeDbQuery(async () => {
      await db.delete(archives).where(eq(archives.id, id));
    }, 'Gagal menghapus arsip.');

    await removeStoredFileIfExists(existing.storedPath);

    await logActivity({
      user: req.authUser,
      action: `Menghapus arsip "${existing.title}"`,
      module: 'Manajemen Arsip',
      entityType: 'archive',
      entityId: id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: 'Arsip berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
