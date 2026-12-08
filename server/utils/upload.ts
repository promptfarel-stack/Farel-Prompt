import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type { Response } from 'express';
import { eq } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import { storedFiles } from '../../src/db/schema.ts';
import {
  ALLOWED_ARCHIVE_EXTENSIONS,
  ALLOWED_IMAGE_EXTENSIONS,
  getJakartaNowISO,
  isAllowedUploadExtension,
  resolveSafeStoragePath,
  sanitizeOriginalFilename,
} from './domain.ts';

export const APP_ROOT = process.cwd();
export const UPLOADS_DIR = path.join(APP_ROOT, 'storage', 'uploads');

export function createMemoryUploadMiddleware(
  allowedSet: Set<string> = ALLOWED_ARCHIVE_EXTENSIONS,
  maxSizeBytes = 10 * 1024 * 1024,
) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxSizeBytes },
    fileFilter: (_req, file, cb) => {
      if (!isAllowedUploadExtension(file.originalname, allowedSet)) {
        cb(new Error('Format berkas tidak diizinkan. Gunakan PDF, DOC, DOCX, XLS, XLSX, JPG, JPEG, atau PNG.'));
        return;
      }
      cb(null, true);
    },
  });
}

export const uploadArchiveFiles = createMemoryUploadMiddleware(ALLOWED_ARCHIVE_EXTENSIONS);
export const uploadIncomingFile = createMemoryUploadMiddleware(ALLOWED_ARCHIVE_EXTENSIONS);
export const uploadOutgoingAttachment = createMemoryUploadMiddleware(ALLOWED_ARCHIVE_EXTENSIONS);
export const uploadSchoolAsset = createMemoryUploadMiddleware(new Set([...ALLOWED_IMAGE_EXTENSIONS, '.pdf']));
export const uploadAvatarAsset = createMemoryUploadMiddleware(ALLOWED_IMAGE_EXTENSIONS);

export const uploadBackupZip = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() !== '.zip') {
      cb(new Error('Berkas pemulihan harus berformat .zip.'));
      return;
    }
    cb(null, true);
  },
});

export const uploadExcelFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext !== '.xlsx' && ext !== '.xls') {
      cb(new Error('Berkas impor siswa harus berformat Excel (.xlsx).'));
      return;
    }
    cb(null, true);
  },
});

export async function saveUploadedFileToDb(
  bucket: 'archives' | 'incoming' | 'outgoing' | 'school' | 'avatars' | 'backups',
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
): Promise<{ storageKey: string; safeName: string; mimeType: string; fileSize: number }> {
  const safeName = sanitizeOriginalFilename(file.originalname);
  const ext = path.extname(safeName).toLowerCase();
  const storageKey = `${bucket}/${Date.now()}-${crypto.randomUUID()}${ext}`;
  const mimeType = file.mimetype || 'application/octet-stream';
  const now = getJakartaNowISO();

  await safeDbQuery(async () => {
    await db.insert(storedFiles).values({
      storageKey,
      mimeType,
      originalName: safeName,
      fileSize: file.size || file.buffer.length,
      dataBase64: file.buffer.toString('base64'),
      createdAt: now,
    });
  }, 'Gagal menyimpan berkas ke penyimpanan database.');

  return {
    storageKey,
    safeName,
    mimeType,
    fileSize: file.size || file.buffer.length,
  };
}

export async function saveRawBufferToDb(params: {
  storageKey: string;
  originalName: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<void> {
  const now = getJakartaNowISO();
  await safeDbQuery(async () => {
    await db
      .insert(storedFiles)
      .values({
        storageKey: params.storageKey,
        mimeType: params.mimeType,
        originalName: params.originalName,
        fileSize: params.buffer.length,
        dataBase64: params.buffer.toString('base64'),
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: storedFiles.storageKey,
        set: {
          mimeType: params.mimeType,
          originalName: params.originalName,
          fileSize: params.buffer.length,
          dataBase64: params.buffer.toString('base64'),
        },
      });
  }, 'Gagal menyimpan berkas ke penyimpanan database.');
}

export async function getStoredFileBuffer(storageKey: string): Promise<{
  buffer: Buffer;
  mimeType: string;
  originalName: string;
} | null> {
  const cleanKey = storageKey.replace(/^uploads\//, '');
  const row = await safeDbQuery(async () => {
    const res = await db
      .select({
        dataBase64: storedFiles.dataBase64,
        mimeType: storedFiles.mimeType,
        originalName: storedFiles.originalName,
      })
      .from(storedFiles)
      .where(eq(storedFiles.storageKey, cleanKey))
      .limit(1);
    return res[0] ?? null;
  }, 'Gagal membaca berkas dari penyimpanan database.');

  if (row) {
    return {
      buffer: Buffer.from(row.dataBase64, 'base64'),
      mimeType: row.mimeType,
      originalName: row.originalName,
    };
  }

  // Fallback to container disk if present
  try {
    const absPath = resolveSafeStoragePath(UPLOADS_DIR, cleanKey);
    if (fs.existsSync(absPath)) {
      return {
        buffer: fs.readFileSync(absPath),
        mimeType: 'application/octet-stream',
        originalName: path.basename(absPath),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export async function serveStoredFile(
  res: Response,
  storageKey: string,
  originalName: string,
  mimeType: string,
  inline: boolean,
): Promise<void> {
  const file = await getStoredFileBuffer(storageKey);
  if (!file) {
    res.status(404).json({ error: 'Berkas tidak ditemukan di penyimpanan.' });
    return;
  }
  const safeName = sanitizeOriginalFilename(originalName || file.originalName);
  res.setHeader('Content-Type', mimeType || file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(file.buffer);
}

export async function removeStoredFileIfExists(storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  const cleanKey = storageKey.replace(/^uploads\//, '');
  try {
    await db.delete(storedFiles).where(eq(storedFiles.storageKey, cleanKey));
  } catch {
    // ignore
  }
  try {
    const absPath = resolveSafeStoragePath(UPLOADS_DIR, cleanKey);
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
    }
  } catch {
    // ignore
  }
}
