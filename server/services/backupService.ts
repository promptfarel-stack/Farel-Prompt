import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { ne, sql } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  academicYears,
  activityLogs,
  archiveCategories,
  archives,
  archiveTagRelations,
  archiveTags,
  attendancePrintSettings,
  attendanceRecords,
  attendanceSessions,
  backups,
  classes,
  customAttendanceSheets,
  customAttendanceTemplates,
  incomingLetterHistory,
  incomingLetters,
  letterAttachments,
  letterheads,
  letterNumberSequences,
  letterTemplates,
  outgoingLetterRevisions,
  outgoingLetters,
  permissions,
  rolePermissions,
  roles,
  schoolHolidays,
  schoolSettings,
  storedFiles,
  studentClassHistory,
  students,
  subjectAttendanceRecords,
  subjectAttendanceSessions,
  subjects,
  teachersStaff,
  teacherSubjectAssignments,
  userPermissions,
  users,
} from '../../src/db/schema.ts';
import { getJakartaNowISO } from '../utils/domain.ts';
import { saveRawBufferToDb } from '../utils/upload.ts';

interface BackupManifest {
  app: string;
  npsn: string;
  format: string;
  created_at: string;
  data_sha256: string;
  file_count: number;
}

interface CloudSqlSnapshot {
  roles: unknown[];
  permissions: unknown[];
  rolePermissions: unknown[];
  users: unknown[];
  userPermissions: unknown[];
  academicYears: unknown[];
  classes: unknown[];
  students: unknown[];
  studentClassHistory: unknown[];
  teachersStaff?: unknown[];
  subjects?: unknown[];
  teacherSubjectAssignments?: unknown[];
  schoolHolidays?: unknown[];
  letterheads?: unknown[];
  archiveCategories: unknown[];
  archives: unknown[];
  archiveTags: unknown[];
  archiveTagRelations: unknown[];
  incomingLetters: unknown[];
  incomingLetterHistory: unknown[];
  letterTemplates: unknown[];
  letterNumberSequences: unknown[];
  outgoingLetters: unknown[];
  outgoingLetterRevisions?: unknown[];
  letterAttachments: unknown[];
  attendanceSessions: unknown[];
  attendanceRecords: unknown[];
  subjectAttendanceSessions?: unknown[];
  subjectAttendanceRecords?: unknown[];
  customAttendanceTemplates?: unknown[];
  customAttendanceSheets?: unknown[];
  attendancePrintSettings?: unknown[];
  schoolSettings: unknown[];
  activityLogs: unknown[];
}

export async function createFullBackup(params: {
  backupType: 'manual' | 'pre_restore';
  notes?: string;
  userId?: number;
  userName: string;
}): Promise<{
  id: number;
  file_name: string;
  file_size: number;
  checksum_sha256: string;
  created_at: string;
}> {
  const now = getJakartaNowISO();
  const stamp = now.replace(/[: ]/g, '-');
  const fileName = `backup-sddk04-${params.backupType}-${stamp}.zip`;
  const storageKey = `backups/${fileName}`;

  const snapshot: CloudSqlSnapshot = await safeDbQuery(async () => ({
    roles: await db.select().from(roles),
    permissions: await db.select().from(permissions),
    rolePermissions: await db.select().from(rolePermissions),
    users: await db.select().from(users),
    userPermissions: await db.select().from(userPermissions),
    academicYears: await db.select().from(academicYears),
    classes: await db.select().from(classes),
    students: await db.select().from(students),
    studentClassHistory: await db.select().from(studentClassHistory),
    teachersStaff: await db.select().from(teachersStaff),
    subjects: await db.select().from(subjects),
    teacherSubjectAssignments: await db.select().from(teacherSubjectAssignments),
    schoolHolidays: await db.select().from(schoolHolidays),
    letterheads: await db.select().from(letterheads),
    archiveCategories: await db.select().from(archiveCategories),
    archives: await db.select().from(archives),
    archiveTags: await db.select().from(archiveTags),
    archiveTagRelations: await db.select().from(archiveTagRelations),
    incomingLetters: await db.select().from(incomingLetters),
    incomingLetterHistory: await db.select().from(incomingLetterHistory),
    letterTemplates: await db.select().from(letterTemplates),
    letterNumberSequences: await db.select().from(letterNumberSequences),
    outgoingLetters: await db.select().from(outgoingLetters),
    outgoingLetterRevisions: await db.select().from(outgoingLetterRevisions),
    letterAttachments: await db.select().from(letterAttachments),
    attendanceSessions: await db.select().from(attendanceSessions),
    attendanceRecords: await db.select().from(attendanceRecords),
    subjectAttendanceSessions: await db.select().from(subjectAttendanceSessions),
    subjectAttendanceRecords: await db.select().from(subjectAttendanceRecords),
    customAttendanceTemplates: await db.select().from(customAttendanceTemplates),
    customAttendanceSheets: await db.select().from(customAttendanceSheets),
    attendancePrintSettings: await db.select().from(attendancePrintSettings),
    schoolSettings: await db.select().from(schoolSettings),
    activityLogs: await db.select().from(activityLogs),
  }), 'Gagal membaca data untuk cadangan.');

  const allFiles = await safeDbQuery(async () => {
    return db
      .select()
      .from(storedFiles)
      .where(ne(storedFiles.storageKey, storageKey));
  }, 'Gagal membaca berkas unggahan untuk cadangan.');

  const uploadEntries = allFiles.filter((f) => !f.storageKey.startsWith('backups/'));
  const dataJsonBytes = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
  const dataSha256 = crypto.createHash('sha256').update(dataJsonBytes).digest('hex');

  const zip = new AdmZip();
  zip.addFile('database/cloudsql_backup.json', dataJsonBytes);
  zip.addFile(
    'uploads/_meta.json',
    Buffer.from(
      JSON.stringify(
        uploadEntries.map((f) => ({
          storageKey: f.storageKey,
          mimeType: f.mimeType,
          originalName: f.originalName,
          fileSize: f.fileSize,
          createdAt: f.createdAt,
        })),
        null,
        2,
      ),
      'utf8',
    ),
  );
  for (const f of uploadEntries) {
    zip.addFile(`uploads/${f.storageKey}`, Buffer.from(f.dataBase64, 'base64'));
  }

  const manifest: BackupManifest = {
    app: 'SD NEGERI DURI KOSAMBI 04 PAGI',
    npsn: '20202080',
    format: 'cloudsql-json-v3',
    created_at: now,
    data_sha256: dataSha256,
    file_count: uploadEntries.length,
  };
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));

  const zipBuffer = zip.toBuffer();
  const zipChecksum = crypto.createHash('sha256').update(zipBuffer).digest('hex');

  await saveRawBufferToDb({
    storageKey,
    originalName: fileName,
    mimeType: 'application/zip',
    buffer: zipBuffer,
  });

  const inserted = await safeDbQuery(async () => {
    const [row] = await db
      .insert(backups)
      .values({
        fileName,
        storedPath: storageKey,
        fileSize: zipBuffer.length,
        checksumSha256: zipChecksum,
        backupType: params.backupType,
        notes: params.notes ?? null,
        createdBy: params.userId ?? null,
        createdByName: params.userName,
        createdAt: now,
      })
      .returning();
    return row;
  }, 'Gagal mencatat metadata backup.');

  return {
    id: inserted.id,
    file_name: fileName,
    file_size: zipBuffer.length,
    checksum_sha256: zipChecksum,
    created_at: now,
  };
}

export function validateBackupZipBuffer(zipBuffer: Buffer): {
  valid: boolean;
  error?: string;
  manifest?: BackupManifest;
  zip?: AdmZip;
  snapshot?: CloudSqlSnapshot;
} {
  try {
    const zip = new AdmZip(zipBuffer);
    const manifestEntry = zip.getEntry('manifest.json');
    const jsonEntry = zip.getEntry('database/cloudsql_backup.json');

    if (!manifestEntry || !jsonEntry) {
      return {
        valid: false,
        error: 'File backup tidak valid atau format lama tidak kompatibel: manifest.json atau database/cloudsql_backup.json tidak ditemukan.',
      };
    }

    const manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as BackupManifest;
    const rawJson = jsonEntry.getData();
    const actualSha = crypto.createHash('sha256').update(rawJson).digest('hex');

    if (manifest.data_sha256 && manifest.data_sha256 !== actualSha) {
      return {
        valid: false,
        error: 'Pemeriksaan integritas SHA-256 data backup gagal. File backup mungkin rusak.',
      };
    }

    const snapshot = JSON.parse(rawJson.toString('utf8')) as CloudSqlSnapshot;
    if (!Array.isArray(snapshot.students) || !Array.isArray(snapshot.users) || !Array.isArray(snapshot.schoolSettings)) {
      return { valid: false, error: 'Struktur tabel di dalam file backup tidak lengkap.' };
    }

    return { valid: true, manifest, zip, snapshot };
  } catch (err) {
    return {
      valid: false,
      error: `Berkas ZIP tidak dapat dibaca: ${(err as Error).message}`,
    };
  }
}

export async function restoreFromValidatedZip(
  zipBuffer: Buffer,
  actor: { id?: number; fullName: string },
): Promise<{
  success: boolean;
  preRestoreBackupFile?: string;
  restoredFilesCount: number;
  error?: string;
}> {
  const validation = validateBackupZipBuffer(zipBuffer);
  if (!validation.valid || !validation.zip || !validation.snapshot) {
    return { success: false, restoredFilesCount: 0, error: validation.error };
  }

  const safety = await createFullBackup({
    backupType: 'pre_restore',
    notes: 'Cadangan otomatis sebelum pemulihan (restore)',
    userId: actor.id,
    userName: actor.fullName,
  });

  const snap = validation.snapshot;
  const metaEntry = validation.zip.getEntry('uploads/_meta.json');
  const metaList = metaEntry
    ? (JSON.parse(metaEntry.getData().toString('utf8')) as Array<{
        storageKey: string;
        mimeType: string;
        originalName: string;
        fileSize: number;
        createdAt: string;
      }>)
    : [];
  const metaMap = new Map(metaList.map((m) => [m.storageKey, m]));

  const uploadEntries = validation.zip
    .getEntries()
    .filter((e) => !e.isDirectory && e.entryName.startsWith('uploads/') && e.entryName !== 'uploads/_meta.json');

  try {
    await db.transaction(async (tx) => {
      // Clear operational tables in reverse FK dependency order (keep backups history intact)
      await tx.delete(activityLogs);
      await tx.delete(customAttendanceSheets);
      await tx.delete(customAttendanceTemplates);
      await tx.delete(subjectAttendanceRecords);
      await tx.delete(subjectAttendanceSessions);
      await tx.delete(attendancePrintSettings);
      await tx.delete(attendanceRecords);
      await tx.delete(attendanceSessions);
      await tx.delete(outgoingLetterRevisions);
      await tx.delete(letterAttachments);
      await tx.delete(outgoingLetters);
      await tx.delete(letterNumberSequences);
      await tx.delete(letterTemplates);
      await tx.delete(letterheads);
      await tx.delete(incomingLetterHistory);
      await tx.delete(incomingLetters);
      await tx.delete(archiveTagRelations);
      await tx.delete(archiveTags);
      await tx.delete(archives);
      await tx.delete(archiveCategories);
      await tx.delete(schoolHolidays);
      await tx.delete(teacherSubjectAssignments);
      await tx.delete(subjects);
      await tx.delete(teachersStaff);
      await tx.delete(studentClassHistory);
      await tx.delete(students);
      await tx.delete(classes);
      await tx.delete(academicYears);
      await tx.delete(userPermissions);
      await tx.delete(schoolSettings);
      await tx.delete(users);
      await tx.delete(rolePermissions);
      await tx.delete(permissions);
      await tx.delete(roles);

      if (snap.roles?.length) await tx.insert(roles).values(snap.roles as never);
      if (snap.permissions?.length) await tx.insert(permissions).values(snap.permissions as never);
      if (snap.rolePermissions?.length) await tx.insert(rolePermissions).values(snap.rolePermissions as never);
      if (snap.users?.length) await tx.insert(users).values(snap.users as never);
      if (snap.userPermissions?.length) await tx.insert(userPermissions).values(snap.userPermissions as never);
      if (snap.academicYears?.length) await tx.insert(academicYears).values(snap.academicYears as never);
      if (snap.classes?.length) await tx.insert(classes).values(snap.classes as never);
      if (snap.students?.length) await tx.insert(students).values(snap.students as never);
      if (snap.studentClassHistory?.length) await tx.insert(studentClassHistory).values(snap.studentClassHistory as never);
      if (snap.teachersStaff?.length) await tx.insert(teachersStaff).values(snap.teachersStaff as never);
      if (snap.subjects?.length) await tx.insert(subjects).values(snap.subjects as never);
      if (snap.teacherSubjectAssignments?.length) await tx.insert(teacherSubjectAssignments).values(snap.teacherSubjectAssignments as never);
      if (snap.schoolHolidays?.length) await tx.insert(schoolHolidays).values(snap.schoolHolidays as never);
      if (snap.letterheads?.length) await tx.insert(letterheads).values(snap.letterheads as never);
      if (snap.archiveCategories?.length) await tx.insert(archiveCategories).values(snap.archiveCategories as never);
      if (snap.archives?.length) await tx.insert(archives).values(snap.archives as never);
      if (snap.archiveTags?.length) await tx.insert(archiveTags).values(snap.archiveTags as never);
      if (snap.archiveTagRelations?.length) await tx.insert(archiveTagRelations).values(snap.archiveTagRelations as never);
      if (snap.incomingLetters?.length) await tx.insert(incomingLetters).values(snap.incomingLetters as never);
      if (snap.incomingLetterHistory?.length) await tx.insert(incomingLetterHistory).values(snap.incomingLetterHistory as never);
      if (snap.letterTemplates?.length) await tx.insert(letterTemplates).values(snap.letterTemplates as never);
      if (snap.letterNumberSequences?.length) await tx.insert(letterNumberSequences).values(snap.letterNumberSequences as never);
      if (snap.outgoingLetters?.length) await tx.insert(outgoingLetters).values(snap.outgoingLetters as never);
      if (snap.outgoingLetterRevisions?.length) await tx.insert(outgoingLetterRevisions).values(snap.outgoingLetterRevisions as never);
      if (snap.letterAttachments?.length) await tx.insert(letterAttachments).values(snap.letterAttachments as never);
      if (snap.attendanceSessions?.length) await tx.insert(attendanceSessions).values(snap.attendanceSessions as never);
      if (snap.attendanceRecords?.length) await tx.insert(attendanceRecords).values(snap.attendanceRecords as never);
      if (snap.subjectAttendanceSessions?.length) await tx.insert(subjectAttendanceSessions).values(snap.subjectAttendanceSessions as never);
      if (snap.subjectAttendanceRecords?.length) await tx.insert(subjectAttendanceRecords).values(snap.subjectAttendanceRecords as never);
      if (snap.customAttendanceTemplates?.length) await tx.insert(customAttendanceTemplates).values(snap.customAttendanceTemplates as never);
      if (snap.customAttendanceSheets?.length) await tx.insert(customAttendanceSheets).values(snap.customAttendanceSheets as never);
      if (snap.attendancePrintSettings?.length) await tx.insert(attendancePrintSettings).values(snap.attendancePrintSettings as never);
      if (snap.schoolSettings?.length) await tx.insert(schoolSettings).values(snap.schoolSettings as never);
      if (snap.activityLogs?.length) await tx.insert(activityLogs).values(snap.activityLogs as never);

      // Restore non-backup stored files
      await tx.delete(storedFiles).where(sql`storage_key NOT LIKE 'backups/%'`);
      const now = getJakartaNowISO();
      for (const entry of uploadEntries) {
        const key = entry.entryName.slice('uploads/'.length);
        const meta = metaMap.get(key);
        const buf = entry.getData();
        await tx.insert(storedFiles).values({
          storageKey: key,
          mimeType: meta?.mimeType || 'application/octet-stream',
          originalName: meta?.originalName || key.split('/').pop() || 'file',
          fileSize: buf.length,
          dataBase64: buf.toString('base64'),
          createdAt: meta?.createdAt || now,
        });
      }
    });

    return {
      success: true,
      preRestoreBackupFile: safety.file_name,
      restoredFilesCount: uploadEntries.length,
    };
  } catch (err) {
    return {
      success: false,
      preRestoreBackupFile: safety.file_name,
      restoredFilesCount: 0,
      error: `Gagal memulihkan database: ${(err as Error).message}`,
    };
  }
}
