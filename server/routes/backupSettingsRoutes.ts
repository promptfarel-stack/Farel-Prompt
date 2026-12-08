import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import { backups, schoolSettings } from '../../src/db/schema.ts';
import { getClientIp, getSchoolSettingsMap, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { createFullBackup, restoreFromValidatedZip, validateBackupZipBuffer } from '../services/backupService.ts';
import { getJakartaNowISO, resolveSafeStoragePath } from '../utils/domain.ts';
import {
  APP_ROOT,
  getStoredFileBuffer,
  saveUploadedFileToDb,
  UPLOADS_DIR,
  uploadBackupZip,
  uploadSchoolAsset,
} from '../utils/upload.ts';

export const backupSettingsRouter = Router();

// --- BACKUPS & RESTORE ---
backupSettingsRouter.get('/backups', requireAuth, requirePermission('backups.manage'), async (_req, res) => {
  try {
    const items = await safeDbQuery(async () => {
      return db
        .select({
          id: backups.id,
          file_name: backups.fileName,
          stored_path: backups.storedPath,
          file_size: backups.fileSize,
          checksum_sha256: backups.checksumSha256,
          backup_type: backups.backupType,
          notes: backups.notes,
          created_by: backups.createdBy,
          created_by_name: backups.createdByName,
          created_at: backups.createdAt,
        })
        .from(backups)
        .orderBy(desc(backups.id));
    }, 'Gagal memuat daftar backup.');
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

backupSettingsRouter.post('/backups', requireAuth, requirePermission('backups.manage'), async (req, res) => {
  try {
    const notes = String(req.body?.notes || '').trim();
    const result = await createFullBackup({
      backupType: 'manual',
      notes: notes || 'Backup manual database dan berkas sekolah',
      userId: req.authUser!.id,
      userName: req.authUser!.fullName,
    });

    await logActivity({
      user: req.authUser,
      action: `Membuat cadangan penuh (${result.file_name})`,
      module: 'Backup & Restore',
      entityType: 'backup',
      entityId: result.id,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ backup: result, message: 'Backup database & berkas berhasil dibuat.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

backupSettingsRouter.get('/backups/:id/download', requireAuth, requirePermission('backups.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = await safeDbQuery(async () => {
      const rows = await db
        .select({ file_name: backups.fileName, stored_path: backups.storedPath })
        .from(backups)
        .where(eq(backups.id, id))
        .limit(1);
      return rows[0];
    }, 'Gagal mengambil informasi backup.');
    if (!row) {
      res.status(404).json({ error: 'Data backup tidak ditemukan.' });
      return;
    }
    const file = await getStoredFileBuffer(row.stored_path);
    if (!file) {
      res.status(404).json({ error: 'File backup tidak ditemukan di penyimpanan.' });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${row.file_name}"`);
    res.send(file.buffer);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

backupSettingsRouter.post(
  '/backups/validate',
  requireAuth,
  requirePermission('backups.manage'),
  uploadBackupZip.single('file'),
  (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Pilih file backup (.zip).' });
      return;
    }
    const validation = validateBackupZipBuffer(req.file.buffer);
    if (!validation.valid) {
      res.status(400).json({ valid: false, error: validation.error });
      return;
    }
    res.json({ valid: true, manifest: validation.manifest });
  },
);

backupSettingsRouter.post(
  '/backups/restore',
  requireAuth,
  requirePermission('backups.manage'),
  uploadBackupZip.single('file'),
  async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file backup (.zip) untuk dipulihkan.' });
        return;
      }
      const outcome = await restoreFromValidatedZip(req.file.buffer, {
        id: req.authUser!.id,
        fullName: req.authUser!.fullName,
      });
      if (!outcome.success) {
        res.status(400).json({ error: outcome.error });
        return;
      }

      await logActivity({
        user: req.authUser,
        action: 'Melakukan restore database dan berkas dari backup ZIP',
        module: 'Backup & Restore',
        details: `Backup pengaman: ${outcome.preRestoreBackupFile}, berkas dipulihkan: ${outcome.restoredFilesCount}`,
        ipAddress: getClientIp(req),
      });

      res.json({
        ok: true,
        ...outcome,
        message: 'Pemulihan data berhasil. Cadangan pengaman sebelum restore telah dibuat otomatis.',
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

// --- SCHOOL SETTINGS & OFFICIAL ASSETS ---
backupSettingsRouter.get('/settings', requireAuth, async (_req, res) => {
  try {
    res.json({ settings: await getSchoolSettingsMap() });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

backupSettingsRouter.put('/settings', requireAuth, requirePermission('settings.manage'), async (req, res) => {
  try {
    const updates = (req.body?.settings ?? req.body ?? {}) as Record<string, unknown>;
    const current = await getSchoolSettingsMap();
    const now = getJakartaNowISO();

    const canEditNpsn = req.authUser!.roleCode === 'admin' || req.authUser!.permissions.includes('settings.npsn');
    if (updates.npsn !== undefined && String(updates.npsn).trim() !== current.npsn && !canEditNpsn) {
      res.status(403).json({ error: 'Perubahan NPSN hanya diperbolehkan bagi admin dengan kewenangan khusus.' });
      return;
    }

    const allowedKeys = new Set([
      'school_name', 'npsn', 'jenjang', 'status_sekolah',
      'kop_line1', 'kop_line2', 'kop_line3', 'kop_address_line1', 'kop_address_line2',
      'address', 'phone', 'email', 'city_name',
      'kop_mode', 'kop_show_npsn', 'kop_show_school_logo_right',
      'signer_name', 'signer_nip', 'signer_nrk', 'signer_title',
      'letter_number_pattern', 'letter_default_code', 'letter_reset_period',
      'timezone', 'date_format',
      'google_login_enabled', 'google_allowed_domains', 'google_allowed_emails',
    ]);

    await safeDbQuery(async () => {
      for (const [key, val] of Object.entries(updates)) {
        if (!allowedKeys.has(key)) continue;
        const cleanVal = String(val ?? '').trim();
        await db
          .insert(schoolSettings)
          .values({
            settingKey: key,
            settingValue: cleanVal,
            updatedBy: req.authUser!.id,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: schoolSettings.settingKey,
            set: {
              settingValue: cleanVal,
              updatedBy: req.authUser!.id,
              updatedAt: now,
            },
          });
      }
    }, 'Gagal menyimpan pengaturan sekolah.');

    await logActivity({
      user: req.authUser,
      action: 'Memperbarui pengaturan identitas & sistem sekolah',
      module: 'Pengaturan',
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, settings: await getSchoolSettingsMap(), message: 'Pengaturan berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

backupSettingsRouter.post(
  '/settings/asset',
  requireAuth,
  requirePermission('settings.manage'),
  uploadSchoolAsset.single('file'),
  async (req, res) => {
    try {
      const assetKey = String(req.body?.asset_key || '').trim();
      const validKeys = new Set(['logo_path', 'kop_logo_path', 'kop_custom_image_path', 'signature_image_path', 'stamp_image_path']);
      if (!validKeys.has(assetKey)) {
        res.status(400).json({ error: 'Jenis aset pengaturan tidak valid.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file gambar untuk diunggah.' });
        return;
      }

      const saved = await saveUploadedFileToDb('school', req.file);
      const relPath = `uploads/${saved.storageKey}`;
      const now = getJakartaNowISO();

      await safeDbQuery(async () => {
        await db
          .insert(schoolSettings)
          .values({
            settingKey: assetKey,
            settingValue: relPath,
            updatedBy: req.authUser!.id,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: schoolSettings.settingKey,
            set: {
              settingValue: relPath,
              updatedBy: req.authUser!.id,
              updatedAt: now,
            },
          });
      }, 'Gagal menyimpan aset visual sekolah.');

      await logActivity({
        user: req.authUser,
        action: `Mengunggah aset resmi (${assetKey})`,
        module: 'Pengaturan',
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true, setting_key: assetKey, value: relPath, message: 'Aset visual berhasil diperbarui.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

// Publicly-safe route for rendering school visual assets (logo/kop/signature/stamp) from Cloud SQL or static assets
backupSettingsRouter.get('/school-asset/:key', async (req, res) => {
  try {
    const key = String(req.params.key || '');
    const validKeys = new Set(['logo_path', 'kop_logo_path', 'kop_custom_image_path', 'signature_image_path', 'stamp_image_path']);
    if (!validKeys.has(key)) {
      res.status(404).end();
      return;
    }
    const settings = await getSchoolSettingsMap();
    const val = settings[key];
    if (!val) {
      res.status(404).end();
      return;
    }
    if (val.startsWith('/assets/')) {
      const p = path.join(APP_ROOT, 'public', val.slice(1));
      if (fs.existsSync(p)) {
        res.sendFile(p);
        return;
      }
    } else if (val.startsWith('uploads/')) {
      const stored = await getStoredFileBuffer(val);
      if (stored) {
        res.setHeader('Content-Type', stored.mimeType || 'image/png');
        res.send(stored.buffer);
        return;
      }
      try {
        const p = resolveSafeStoragePath(UPLOADS_DIR, val.replace(/^uploads\//, ''));
        if (fs.existsSync(p)) {
          res.sendFile(p);
          return;
        }
      } catch {
        res.status(404).end();
        return;
      }
    }
    res.status(404).end();
  } catch {
    res.status(404).end();
  }
});
