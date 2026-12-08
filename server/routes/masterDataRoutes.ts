import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  academicYears,
  classes,
  letterheads,
  roles,
  schoolHolidays,
  students,
  subjects,
  teachersStaff,
  teacherSubjectAssignments,
  users,
} from '../../src/db/schema.ts';
import { getClientIp, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { getJakartaNowISO, hashPassword, resolveSafeStoragePath } from '../utils/domain.ts';
import { APP_ROOT, getStoredFileBuffer, saveUploadedFileToDb, UPLOADS_DIR, uploadSchoolAsset } from '../utils/upload.ts';

export const masterDataRouter = Router();

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[] = []): T[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonObject<T extends object>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

// ==========================================
// 1. TEACHERS & TENDIK (GURU & TENAGA KEPENDIDIKAN)
// ==========================================
masterDataRouter.get('/teachers', requireAuth, requirePermission('teachers.view'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const category = String(req.query.category || '').trim();
    const activeOnly = req.query.active_only === '1';

    const conditions: SQL[] = [];
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          ilike(teachersStaff.fullName, pat),
          ilike(teachersStaff.nip, pat),
          ilike(teachersStaff.nuptk, pat),
          ilike(teachersStaff.position, pat),
        )!,
      );
    }
    if (category) conditions.push(eq(teachersStaff.category, category));
    if (activeOnly) conditions.push(eq(teachersStaff.isActive, 1));

    const items = await safeDbQuery(async () => {
      const rows = await db
        .select({
          id: teachersStaff.id,
          nip: teachersStaff.nip,
          nuptk: teachersStaff.nuptk,
          nrk: teachersStaff.nrk,
          full_name: teachersStaff.fullName,
          category: teachersStaff.category,
          position: teachersStaff.position,
          employment_status: teachersStaff.employmentStatus,
          email: teachersStaff.email,
          phone: teachersStaff.phone,
          user_id: teachersStaff.userId,
          is_active: teachersStaff.isActive,
          created_at: teachersStaff.createdAt,
          updated_at: teachersStaff.updatedAt,
        })
        .from(teachersStaff)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(teachersStaff.isActive), asc(teachersStaff.fullName));
      return rows;
    }, 'Gagal memuat data guru & tenaga kependidikan.');

    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.post('/teachers', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const fullName = String(b.full_name || '').trim();
    const category = ['guru_kelas', 'guru_mapel', 'tendik', 'kepala_sekolah'].includes(String(b.category))
      ? String(b.category)
      : 'guru_kelas';
    if (!fullName) {
      res.status(400).json({ error: 'Nama lengkap guru / tendik wajib diisi.' });
      return;
    }

    const now = getJakartaNowISO();
    const nip = b.nip ? String(b.nip).trim() : null;
    const nuptk = b.nuptk ? String(b.nuptk).trim() : null;
    const nrk = b.nrk ? String(b.nrk).trim() : null;
    const position = b.position ? String(b.position).trim() : null;
    const employmentStatus = b.employment_status ? String(b.employment_status).trim() : 'PNS / PPPK';
    const email = b.email ? String(b.email).trim().toLowerCase() : null;
    const phone = b.phone ? String(b.phone).trim() : null;
    let userId: number | null = b.user_id ? Number(b.user_id) : null;

    const created = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        if (!userId && b.auto_create_user && b.username) {
          const cleanUsername = String(b.username).trim().toLowerCase();
          if (/^[a-z0-9._-]{3,30}$/.test(cleanUsername)) {
            const roleCode =
              category === 'kepala_sekolah'
                ? 'kepala_sekolah'
                : category === 'guru_mapel'
                  ? 'guru_mapel'
                  : category === 'tendik'
                    ? 'staf'
                    : 'guru';
            const roleRows = await tx.select({ id: roles.id }).from(roles).where(eq(roles.code, roleCode)).limit(1);
            const fallbackRole = roleRows[0] ?? (await tx.select({ id: roles.id }).from(roles).limit(1))[0];
            const dupUser = await tx
              .select({ id: users.id })
              .from(users)
              .where(sql`lower(${users.username}) = ${cleanUsername}`)
              .limit(1);
            if (dupUser.length === 0 && fallbackRole) {
              const rawPass = String(b.password || '').trim();
              const [newUser] = await tx
                .insert(users)
                .values({
                  username: cleanUsername,
                  fullName,
                  email,
                  nip,
                  position: position || (category === 'guru_mapel' ? 'Guru Mata Pelajaran' : 'Guru / Tendik'),
                  passwordHash: rawPass.length >= 8 ? hashPassword(rawPass) : null,
                  roleId: fallbackRole.id,
                  assignedClassIds: '[]',
                  assignedSubjectIds: '[]',
                  isActive: 1,
                  createdAt: now,
                  updatedAt: now,
                })
                .returning({ id: users.id });
              userId = newUser.id;
            }
          }
        }

        const [ins] = await tx
          .insert(teachersStaff)
          .values({
            nip,
            nuptk,
            nrk,
            fullName,
            category,
            position,
            employmentStatus,
            email,
            phone,
            userId,
            isActive: b.is_active === 0 || b.is_active === false ? 0 : 1,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: teachersStaff.id });

        return { id: ins.id, userId };
      });
    }, 'Gagal menambahkan data guru / tendik.');

    await logActivity({
      user: req.authUser,
      action: `Menambah data guru/tendik "${fullName}"`,
      module: 'Data Master',
      entityType: 'teacher_staff',
      entityId: created.id,
      details: `${category}${nip ? ` · NIP ${nip}` : ''}`,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ id: created.id, user_id: created.userId, message: 'Data guru / tendik berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.put('/teachers/:id', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(teachersStaff).where(eq(teachersStaff.id, id)).limit(1);
      return rows[0];
    }, 'Gagal memeriksa data guru / tendik.');

    if (!existing) {
      res.status(404).json({ error: 'Data guru / tendik tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    const fullName = String(b.full_name ?? existing.fullName).trim();
    if (!fullName) {
      res.status(400).json({ error: 'Nama lengkap wajib diisi.' });
      return;
    }
    const category = ['guru_kelas', 'guru_mapel', 'tendik', 'kepala_sekolah'].includes(String(b.category))
      ? String(b.category)
      : existing.category;
    const now = getJakartaNowISO();

    const nextUserId = b.user_id !== undefined ? (b.user_id ? Number(b.user_id) : null) : existing.userId;
    const nextNip = b.nip !== undefined ? String(b.nip || '').trim() || null : existing.nip;
    const nextPosition = b.position !== undefined ? String(b.position || '').trim() || null : existing.position;
    const nextEmail = b.email !== undefined ? String(b.email || '').trim().toLowerCase() || null : existing.email;
    const nextActive = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.isActive;

    await safeDbQuery(async () => {
      await db.transaction(async (tx) => {
        await tx
          .update(teachersStaff)
          .set({
            nip: nextNip,
            nuptk: b.nuptk !== undefined ? String(b.nuptk || '').trim() || null : existing.nuptk,
            nrk: b.nrk !== undefined ? String(b.nrk || '').trim() || null : existing.nrk,
            fullName,
            category,
            position: nextPosition,
            employmentStatus:
              b.employment_status !== undefined
                ? String(b.employment_status || '').trim() || null
                : existing.employmentStatus,
            email: nextEmail,
            phone: b.phone !== undefined ? String(b.phone || '').trim() || null : existing.phone,
            userId: nextUserId,
            isActive: nextActive,
            updatedAt: now,
          })
          .where(eq(teachersStaff.id, id));

        if (nextUserId && b.sync_to_user) {
          await tx
            .update(users)
            .set({
              fullName,
              nip: nextNip,
              position: nextPosition,
              updatedAt: now,
            })
            .where(eq(users.id, nextUserId));
        }
      });
    }, 'Gagal memperbarui data guru / tendik.');

    await logActivity({
      user: req.authUser,
      action: `Memperbarui data guru/tendik "${fullName}"`,
      module: 'Data Master',
      entityType: 'teacher_staff',
      entityId: id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, message: 'Data guru / tendik berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.delete('/teachers/:id', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select({ fullName: teachersStaff.fullName }).from(teachersStaff).where(eq(teachersStaff.id, id)).limit(1);
      return rows[0];
    }, 'Gagal memeriksa data guru.');

    if (!existing) {
      res.status(404).json({ error: 'Data guru / tendik tidak ditemukan.' });
      return;
    }

    await safeDbQuery(async () => {
      await db.delete(teachersStaff).where(eq(teachersStaff.id, id));
    }, 'Gagal menghapus data guru / tendik.');

    await logActivity({
      user: req.authUser,
      action: `Menghapus data guru/tendik "${existing.fullName}"`,
      module: 'Data Master',
      entityType: 'teacher_staff',
      entityId: id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, message: 'Data guru / tendik berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// 2. HOMEROOM ASSIGNMENTS (WALI KELAS)
// ==========================================
masterDataRouter.put('/classes/:id/homeroom', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const classId = Number(req.params.id);
    const cls = await safeDbQuery(async () => {
      const rows = await db.select().from(classes).where(eq(classes.id, classId)).limit(1);
      return rows[0];
    }, 'Gagal mencari kelas.');

    if (!cls) {
      res.status(404).json({ error: 'Kelas tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    let teacherName = b.homeroom_teacher !== undefined ? String(b.homeroom_teacher || '').trim() || null : cls.homeroomTeacher;
    let teacherNip = b.homeroom_nip !== undefined ? String(b.homeroom_nip || '').trim() || null : cls.homeroomNip;
    const teacherId = b.teacher_id ? Number(b.teacher_id) : null;
    const now = getJakartaNowISO();

    await safeDbQuery(async () => {
      await db.transaction(async (tx) => {
        if (teacherId) {
          const tRows = await tx.select().from(teachersStaff).where(eq(teachersStaff.id, teacherId)).limit(1);
          if (tRows[0]) {
            teacherName = tRows[0].fullName;
            teacherNip = tRows[0].nip;
            if (tRows[0].userId) {
              const uRows = await tx
                .select({ assignedClassIds: users.assignedClassIds })
                .from(users)
                .where(eq(users.id, tRows[0].userId))
                .limit(1);
              if (uRows[0]) {
                const currentIds = parseJsonArray<number>(uRows[0].assignedClassIds, []);
                if (!currentIds.includes(classId)) {
                  currentIds.push(classId);
                  await tx
                    .update(users)
                    .set({ assignedClassIds: JSON.stringify(currentIds), updatedAt: now })
                    .where(eq(users.id, tRows[0].userId));
                }
              }
            }
          }
        }
        await tx
          .update(classes)
          .set({ homeroomTeacher: teacherName, homeroomNip: teacherNip, updatedAt: now })
          .where(eq(classes.id, classId));
      });
    }, 'Gagal memperbarui wali kelas.');

    await logActivity({
      user: req.authUser,
      action: `Menetapkan wali kelas ${cls.name}: ${teacherName || '-'}`,
      module: 'Data Master',
      entityType: 'class',
      entityId: classId,
      ipAddress: getClientIp(req),
    });

    res.json({
      ok: true,
      homeroom_teacher: teacherName,
      homeroom_nip: teacherNip,
      message: `Wali kelas ${cls.name} berhasil diperbarui.`,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// 3. SUBJECTS (MATA PELAJARAN)
// ==========================================
masterDataRouter.get('/subjects', requireAuth, requirePermission('teachers.view'), async (_req, res) => {
  try {
    const items = await safeDbQuery(async () => {
      return db
        .select({
          id: subjects.id,
          code: subjects.code,
          name: subjects.name,
          category: subjects.category,
          is_active: subjects.isActive,
        })
        .from(subjects)
        .orderBy(desc(subjects.isActive), asc(subjects.name));
    }, 'Gagal memuat daftar mata pelajaran.');
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.post('/subjects', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const code = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const name = String(b.name || '').trim();
    const category = String(b.category || 'Wajib').trim();

    if (!code || !name) {
      res.status(400).json({ error: 'Kode dan nama mata pelajaran wajib diisi.' });
      return;
    }

    const dup = await safeDbQuery(async () => {
      return db.select({ id: subjects.id }).from(subjects).where(eq(subjects.code, code)).limit(1);
    }, 'Gagal memeriksa kode mapel.');
    if (dup.length > 0) {
      res.status(409).json({ error: `Kode mata pelajaran "${code}" sudah terdaftar.` });
      return;
    }

    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(subjects)
        .values({ code, name, category, isActive: 1, createdAt: now, updatedAt: now })
        .returning({ id: subjects.id });
      return row;
    }, 'Gagal menyimpan mata pelajaran.');

    await logActivity({
      user: req.authUser,
      action: `Menambah mata pelajaran "${name}" (${code})`,
      module: 'Data Master',
      entityType: 'subject',
      entityId: inserted.id,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ id: inserted.id, message: 'Mata pelajaran berhasil ditambahkan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.put('/subjects/:id', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(subjects).where(eq(subjects.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari mata pelajaran.');
    if (!existing) {
      res.status(404).json({ error: 'Mata pelajaran tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    const name = String(b.name ?? existing.name).trim();
    const category = String(b.category ?? existing.category).trim();
    const isActive = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.isActive;

    await safeDbQuery(async () => {
      await db
        .update(subjects)
        .set({ name, category, isActive, updatedAt: getJakartaNowISO() })
        .where(eq(subjects.id, id));
    }, 'Gagal memperbarui mata pelajaran.');

    res.json({ ok: true, message: 'Mata pelajaran berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.delete('/subjects/:id', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    await safeDbQuery(async () => {
      await db.delete(subjects).where(eq(subjects.id, id));
    }, 'Gagal menghapus mata pelajaran.');
    res.json({ ok: true, message: 'Mata pelajaran berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// 4. TEACHER-SUBJECT-CLASS ASSIGNMENTS
// ==========================================
masterDataRouter.get('/assignments', requireAuth, requirePermission('teachers.view'), async (req, res) => {
  try {
    const academicYearId = req.query.academic_year_id ? Number(req.query.academic_year_id) : null;
    const semester = req.query.semester ? String(req.query.semester) : null;
    const teacherId = req.query.teacher_id ? Number(req.query.teacher_id) : null;
    const subjectId = req.query.subject_id ? Number(req.query.subject_id) : null;

    const conditions: SQL[] = [];
    if (academicYearId) conditions.push(eq(teacherSubjectAssignments.academicYearId, academicYearId));
    if (semester) conditions.push(eq(teacherSubjectAssignments.semester, semester));
    if (teacherId) conditions.push(eq(teacherSubjectAssignments.teacherId, teacherId));
    if (subjectId) conditions.push(eq(teacherSubjectAssignments.subjectId, subjectId));

    const items = await safeDbQuery(async () => {
      return db
        .select({
          id: teacherSubjectAssignments.id,
          teacher_id: teacherSubjectAssignments.teacherId,
          teacher_name: teachersStaff.fullName,
          teacher_nip: teachersStaff.nip,
          subject_id: teacherSubjectAssignments.subjectId,
          subject_code: subjects.code,
          subject_name: subjects.name,
          class_id: teacherSubjectAssignments.classId,
          class_name: classes.name,
          academic_year_id: teacherSubjectAssignments.academicYearId,
          academic_year_name: academicYears.name,
          semester: teacherSubjectAssignments.semester,
          day_of_week: teacherSubjectAssignments.dayOfWeek,
          time_slot: teacherSubjectAssignments.timeSlot,
          notes: teacherSubjectAssignments.notes,
          is_active: teacherSubjectAssignments.isActive,
        })
        .from(teacherSubjectAssignments)
        .innerJoin(teachersStaff, eq(teachersStaff.id, teacherSubjectAssignments.teacherId))
        .innerJoin(subjects, eq(subjects.id, teacherSubjectAssignments.subjectId))
        .innerJoin(classes, eq(classes.id, teacherSubjectAssignments.classId))
        .innerJoin(academicYears, eq(academicYears.id, teacherSubjectAssignments.academicYearId))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(teachersStaff.fullName), asc(subjects.name), asc(classes.gradeLevel), asc(classes.name));
    }, 'Gagal memuat penugasan guru mata pelajaran.');

    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.get('/my-assignments', requireAuth, async (req, res) => {
  try {
    const auth = req.authUser!;
    if (!auth.teacherStaffId) {
      res.json({ items: [] });
      return;
    }
    const items = await safeDbQuery(async () => {
      return db
        .select({
          id: teacherSubjectAssignments.id,
          teacher_id: teacherSubjectAssignments.teacherId,
          teacher_name: teachersStaff.fullName,
          subject_id: teacherSubjectAssignments.subjectId,
          subject_code: subjects.code,
          subject_name: subjects.name,
          class_id: teacherSubjectAssignments.classId,
          class_name: classes.name,
          academic_year_id: teacherSubjectAssignments.academicYearId,
          academic_year_name: academicYears.name,
          semester: teacherSubjectAssignments.semester,
          day_of_week: teacherSubjectAssignments.dayOfWeek,
          time_slot: teacherSubjectAssignments.timeSlot,
          notes: teacherSubjectAssignments.notes,
          is_active: teacherSubjectAssignments.isActive,
        })
        .from(teacherSubjectAssignments)
        .innerJoin(teachersStaff, eq(teachersStaff.id, teacherSubjectAssignments.teacherId))
        .innerJoin(subjects, eq(subjects.id, teacherSubjectAssignments.subjectId))
        .innerJoin(classes, eq(classes.id, teacherSubjectAssignments.classId))
        .innerJoin(academicYears, eq(academicYears.id, teacherSubjectAssignments.academicYearId))
        .where(and(eq(teacherSubjectAssignments.teacherId, auth.teacherStaffId!), eq(teacherSubjectAssignments.isActive, 1)))
        .orderBy(asc(subjects.name), asc(classes.gradeLevel), asc(classes.name));
    }, 'Gagal memuat penugasan mengajar Anda.');
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.post('/assignments', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const teacherId = Number(b.teacher_id);
    const subjectId = Number(b.subject_id);
    const academicYearId = Number(b.academic_year_id);
    const semester = b.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const classIds: number[] = Array.isArray(b.class_ids)
      ? b.class_ids.map(Number).filter(Number.isFinite)
      : b.class_id
        ? [Number(b.class_id)]
        : [];

    if (!teacherId || !subjectId || !academicYearId || classIds.length === 0) {
      res.status(400).json({ error: 'Guru, mata pelajaran, tahun ajaran, dan minimal satu kelas wajib dipilih.' });
      return;
    }

    const now = getJakartaNowISO();
    const dayOfWeek = b.day_of_week ? String(b.day_of_week).trim() : null;
    const timeSlot = b.time_slot ? String(b.time_slot).trim() : null;
    const notes = b.notes ? String(b.notes).trim() : null;

    await safeDbQuery(async () => {
      await db.transaction(async (tx) => {
        for (const cid of classIds) {
          await tx
            .insert(teacherSubjectAssignments)
            .values({
              teacherId,
              subjectId,
              classId: cid,
              academicYearId,
              semester,
              dayOfWeek,
              timeSlot,
              notes,
              isActive: 1,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [
                teacherSubjectAssignments.teacherId,
                teacherSubjectAssignments.subjectId,
                teacherSubjectAssignments.classId,
                teacherSubjectAssignments.academicYearId,
                teacherSubjectAssignments.semester,
              ],
              set: {
                dayOfWeek,
                timeSlot,
                notes,
                isActive: 1,
                updatedAt: now,
              },
            });
        }

        const tRows = await tx.select({ userId: teachersStaff.userId }).from(teachersStaff).where(eq(teachersStaff.id, teacherId)).limit(1);
        if (tRows[0]?.userId) {
          const allAssigns = await tx
            .select({ subjectId: teacherSubjectAssignments.subjectId })
            .from(teacherSubjectAssignments)
            .where(and(eq(teacherSubjectAssignments.teacherId, teacherId), eq(teacherSubjectAssignments.isActive, 1)));
          const uniqSubjIds = Array.from(new Set(allAssigns.map((a) => a.subjectId)));
          await tx
            .update(users)
            .set({ assignedSubjectIds: JSON.stringify(uniqSubjIds), updatedAt: now })
            .where(eq(users.id, tRows[0].userId));
        }
      });
    }, 'Gagal menyimpan penugasan guru mata pelajaran.');

    await logActivity({
      user: req.authUser,
      action: `Menetapkan penugasan guru mapel (${classIds.length} kelas)`,
      module: 'Data Master',
      entityType: 'teacher_subject_assignment',
      entityId: teacherId,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ ok: true, message: `Penugasan untuk ${classIds.length} kelas berhasil disimpan.` });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.delete('/assignments/:id', requireAuth, requirePermission('teachers.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    await safeDbQuery(async () => {
      await db.delete(teacherSubjectAssignments).where(eq(teacherSubjectAssignments.id, id));
    }, 'Gagal menghapus penugasan.');
    res.json({ ok: true, message: 'Penugasan berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// 5. PARENTS / WALI MURID OVERVIEW
// ==========================================
masterDataRouter.get('/parents-overview', requireAuth, requirePermission('students.view'), async (req, res) => {
  try {
    const classId = req.query.class_id ? Number(req.query.class_id) : null;
    const q = String(req.query.q || '').trim();
    const conditions = [eq(students.status, 'Aktif')];
    if (classId) conditions.push(eq(students.classId, classId));
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          ilike(students.fullName, pat),
          ilike(students.parentName, pat),
          ilike(students.fatherName, pat),
          ilike(students.motherName, pat),
          ilike(students.guardianName, pat),
          ilike(students.parentPhone, pat),
        )!,
      );
    }

    const items = await safeDbQuery(async () => {
      return db
        .select({
          student_id: students.id,
          nis: students.nis,
          student_name: students.fullName,
          class_id: students.classId,
          class_name: classes.name,
          parent_name: students.parentName,
          father_name: students.fatherName,
          mother_name: students.motherName,
          guardian_name: students.guardianName,
          parent_phone: students.parentPhone,
          address: students.address,
        })
        .from(students)
        .leftJoin(classes, eq(classes.id, students.classId))
        .where(and(...conditions))
        .orderBy(asc(classes.gradeLevel), asc(classes.name), asc(students.fullName))
        .limit(300);
    }, 'Gagal memuat data orang tua / wali murid.');

    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// 6. HOLIDAY CALENDAR (KALENDER LIBUR SEKOLAH)
// ==========================================
masterDataRouter.get('/holidays', requireAuth, requirePermission('holidays.view'), async (req, res) => {
  try {
    const year = req.query.year ? String(req.query.year).trim() : '';
    const month = req.query.month ? String(req.query.month).trim().padStart(2, '0') : '';

    const items = await safeDbQuery(async () => {
      const rows = await db.select().from(schoolHolidays).orderBy(asc(schoolHolidays.startDate));
      return rows
        .filter((h) => {
          if (!year) return true;
          if (month && month !== '00') {
            const ymStart = `${year}-${month}-01`;
            const ymEnd = `${year}-${month}-31`;
            return h.startDate <= ymEnd && h.endDate >= ymStart;
          }
          return h.startDate.startsWith(year) || h.endDate.startsWith(year);
        })
        .map((h) => ({
          id: h.id,
          title: h.title,
          start_date: h.startDate,
          end_date: h.endDate,
          holiday_type: h.holidayType,
          scope: h.scope === 'classes' ? 'classes' : 'all',
          class_ids: parseJsonArray<number>(h.classIdsJson, []),
          description: h.description,
          created_at: h.createdAt,
        }));
    }, 'Gagal memuat kalender libur sekolah.');

    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.post('/holidays', requireAuth, requirePermission('holidays.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const title = String(b.title || '').trim();
    const startDate = String(b.start_date || '').trim();
    const endDate = String(b.end_date || startDate).trim();
    const holidayType = String(b.holiday_type || 'Libur Khusus Sekolah').trim();
    const scope = b.scope === 'classes' ? 'classes' : 'all';
    const classIds =
      scope === 'classes' && Array.isArray(b.class_ids)
        ? b.class_ids.map(Number).filter(Number.isFinite)
        : [];
    const description = b.description ? String(b.description).trim() : null;

    if (!title || !startDate) {
      res.status(400).json({ error: 'Judul dan tanggal mulai libur/kegiatan wajib diisi.' });
      return;
    }
    if (endDate < startDate) {
      res.status(400).json({ error: 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.' });
      return;
    }

    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(schoolHolidays)
        .values({
          title,
          startDate,
          endDate,
          holidayType,
          scope,
          classIdsJson: JSON.stringify(classIds),
          description,
          createdBy: req.authUser!.id,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schoolHolidays.id });
      return row;
    }, 'Gagal menyimpan jadwal libur.');

    await logActivity({
      user: req.authUser,
      action: `Menambah jadwal libur "${title}" (${startDate}${endDate !== startDate ? ` s.d. ${endDate}` : ''})`,
      module: 'Kalender Libur',
      entityType: 'school_holiday',
      entityId: inserted.id,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ id: inserted.id, message: 'Jadwal libur berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.put('/holidays/:id', requireAuth, requirePermission('holidays.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(schoolHolidays).where(eq(schoolHolidays.id, id)).limit(1);
      return rows[0];
    }, 'Gagal memeriksa data libur.');
    if (!existing) {
      res.status(404).json({ error: 'Jadwal libur tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    const title = String(b.title ?? existing.title).trim();
    const startDate = String(b.start_date ?? existing.startDate).trim();
    const endDate = String(b.end_date ?? existing.endDate).trim();
    const scope = b.scope === 'classes' ? 'classes' : b.scope === 'all' ? 'all' : existing.scope;
    const classIds =
      b.class_ids !== undefined
        ? Array.isArray(b.class_ids)
          ? b.class_ids.map(Number).filter(Number.isFinite)
          : []
        : parseJsonArray<number>(existing.classIdsJson, []);

    if (endDate < startDate) {
      res.status(400).json({ error: 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.' });
      return;
    }

    await safeDbQuery(async () => {
      await db
        .update(schoolHolidays)
        .set({
          title,
          startDate,
          endDate,
          holidayType: String(b.holiday_type ?? existing.holidayType).trim(),
          scope,
          classIdsJson: JSON.stringify(scope === 'classes' ? classIds : []),
          description: b.description !== undefined ? String(b.description || '').trim() || null : existing.description,
          updatedAt: getJakartaNowISO(),
        })
        .where(eq(schoolHolidays.id, id));
    }, 'Gagal memperbarui jadwal libur.');

    res.json({ ok: true, message: 'Jadwal libur berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.delete('/holidays/:id', requireAuth, requirePermission('holidays.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    await safeDbQuery(async () => {
      await db.delete(schoolHolidays).where(eq(schoolHolidays.id, id));
    }, 'Gagal menghapus jadwal libur.');
    res.json({ ok: true, message: 'Jadwal libur berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ==========================================
// 7. LETTERHEADS (KOP SURAT 1, KOP SURAT 2 & CUSTOM)
// ==========================================
function mapLetterheadRow(r: typeof letterheads.$inferSelect) {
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
    rule_style: (r.ruleStyle === 'single' || r.ruleStyle === 'double' ? r.ruleStyle : 'triple') as
      | 'single'
      | 'double'
      | 'triple',
    font_family: r.fontFamily === 'sans' ? 'sans' : 'times',
    config: parseJsonObject(r.configJson, {}),
    is_active: r.isActive,
  };
}

masterDataRouter.get('/letterheads', requireAuth, async (_req, res) => {
  try {
    const items = await safeDbQuery(async () => {
      const rows = await db.select().from(letterheads).where(eq(letterheads.isActive, 1)).orderBy(asc(letterheads.id));
      return rows.map(mapLetterheadRow);
    }, 'Gagal memuat daftar kop surat.');
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.post('/letterheads', requireAuth, requirePermission('letterheads.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const name = String(b.name || '').trim();
    const code = String(b.code || `KOP_${Date.now()}`).trim();
    if (!name) {
      res.status(400).json({ error: 'Nama profil kop surat wajib diisi.' });
      return;
    }

    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        if (b.is_default) {
          await tx.update(letterheads).set({ isDefault: 0 });
        }
        const [row] = await tx
          .insert(letterheads)
          .values({
            code,
            name,
            isDefault: b.is_default ? 1 : 0,
            mode: b.mode === 'custom_image' ? 'custom_image' : 'template',
            line1: String(b.line1 || 'PEMERINTAH PROVINSI DAERAH KHUSUS IBUKOTA JAKARTA').trim(),
            line2: b.line2 !== undefined ? String(b.line2 || '').trim() || null : 'DINAS PENDIDIKAN',
            line3: String(b.line3 || 'SD NEGERI DURI KOSAMBI 04 PG').trim(),
            addressLine1: String(b.address_line1 || 'Jalan Raya Duri Kosambi No.34 Rt. 010/02 Kel. Duri Kosambi').trim(),
            addressLine2: b.address_line2 !== undefined ? String(b.address_line2 || '').trim() || null : 'Kec. Cengkareng Jakarta Barat 11750',
            postalCode: b.postal_code ? String(b.postal_code).trim() : '11750',
            phone: b.phone ? String(b.phone).trim() : '(021) 38764245',
            email: b.email ? String(b.email).trim() : 'sekdasneg04@gmail.com',
            showNpsn: b.show_npsn ? 1 : 0,
            showPostalRight: b.show_postal_right ? 1 : 0,
            leftLogoPath: b.left_logo_path ? String(b.left_logo_path).trim() : '/assets/logo-jaya-raya.jpg',
            rightLogoPath: b.right_logo_path
              ? String(b.right_logo_path).trim()
              : '/assets/aistudio/WhatsApp_Image_2026-12-05_at_22.37.02__9__1d9cb566.jpeg',
            showRightLogo: b.show_right_logo ? 1 : 0,
            customImagePath: b.custom_image_path ? String(b.custom_image_path).trim() : null,
            ruleStyle: b.rule_style === 'single' || b.rule_style === 'double' ? b.rule_style : 'triple',
            fontFamily: b.font_family === 'sans' ? 'sans' : 'times',
            configJson: JSON.stringify(b.config || {}),
            isActive: 1,
            updatedBy: req.authUser!.id,
            updatedAt: now,
          })
          .returning();
        return row;
      });
    }, 'Gagal membuat kop surat baru.');

    await logActivity({
      user: req.authUser,
      action: `Membuat profil kop surat "${name}"`,
      module: 'Kop Surat',
      entityType: 'letterhead',
      entityId: inserted.id,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ item: mapLetterheadRow(inserted), message: 'Profil kop surat berhasil ditambahkan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.put('/letterheads/:id', requireAuth, requirePermission('letterheads.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(letterheads).where(eq(letterheads.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari kop surat.');

    if (!existing) {
      res.status(404).json({ error: 'Kop surat tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    const now = getJakartaNowISO();
    const updated = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        if (b.is_default) {
          await tx.update(letterheads).set({ isDefault: 0 });
        }
        const [row] = await tx
          .update(letterheads)
          .set({
            name: String(b.name ?? existing.name).trim(),
            isDefault: b.is_default !== undefined ? (b.is_default ? 1 : 0) : existing.isDefault,
            mode: b.mode === 'custom_image' ? 'custom_image' : b.mode === 'template' ? 'template' : existing.mode,
            line1: String(b.line1 ?? existing.line1).trim(),
            line2: b.line2 !== undefined ? String(b.line2 || '').trim() || null : existing.line2,
            line3: String(b.line3 ?? existing.line3).trim(),
            addressLine1: String(b.address_line1 ?? existing.addressLine1).trim(),
            addressLine2:
              b.address_line2 !== undefined ? String(b.address_line2 || '').trim() || null : existing.addressLine2,
            postalCode: b.postal_code !== undefined ? String(b.postal_code || '').trim() || null : existing.postalCode,
            phone: b.phone !== undefined ? String(b.phone || '').trim() || null : existing.phone,
            email: b.email !== undefined ? String(b.email || '').trim() || null : existing.email,
            showNpsn: b.show_npsn !== undefined ? (b.show_npsn ? 1 : 0) : existing.showNpsn,
            showPostalRight: b.show_postal_right !== undefined ? (b.show_postal_right ? 1 : 0) : existing.showPostalRight,
            leftLogoPath:
              b.left_logo_path !== undefined ? String(b.left_logo_path || '').trim() || null : existing.leftLogoPath,
            rightLogoPath:
              b.right_logo_path !== undefined ? String(b.right_logo_path || '').trim() || null : existing.rightLogoPath,
            showRightLogo: b.show_right_logo !== undefined ? (b.show_right_logo ? 1 : 0) : existing.showRightLogo,
            customImagePath:
              b.custom_image_path !== undefined
                ? String(b.custom_image_path || '').trim() || null
                : existing.customImagePath,
            ruleStyle:
              b.rule_style === 'single' || b.rule_style === 'double' || b.rule_style === 'triple'
                ? b.rule_style
                : existing.ruleStyle,
            fontFamily: b.font_family === 'sans' || b.font_family === 'times' ? b.font_family : existing.fontFamily,
            configJson: b.config !== undefined ? JSON.stringify(b.config) : existing.configJson,
            updatedBy: req.authUser!.id,
            updatedAt: now,
          })
          .where(eq(letterheads.id, id))
          .returning();
        return row;
      });
    }, 'Gagal memperbarui kop surat.');

    await logActivity({
      user: req.authUser,
      action: `Memperbarui kop surat "${updated.name}"`,
      module: 'Kop Surat',
      entityType: 'letterhead',
      entityId: id,
      ipAddress: getClientIp(req),
    });

    res.json({ item: mapLetterheadRow(updated), message: 'Pengaturan kop surat berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

masterDataRouter.post(
  '/letterheads/:id/upload-logo',
  requireAuth,
  requirePermission('letterheads.manage'),
  uploadSchoolAsset.single('file'),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const slot = String(req.body?.slot || 'left').trim();
      if (!['left', 'right', 'custom'].includes(slot)) {
        res.status(400).json({ error: 'Slot logo harus left, right, atau custom.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Pilih berkas gambar terlebih dahulu.' });
        return;
      }

      const saved = await saveUploadedFileToDb('school', req.file);
      const relPath = `uploads/${saved.storageKey}`;
      const now = getJakartaNowISO();

      const updated = await safeDbQuery(async () => {
        const setPayload =
          slot === 'left'
            ? { leftLogoPath: relPath, updatedBy: req.authUser!.id, updatedAt: now }
            : slot === 'right'
              ? { rightLogoPath: relPath, showRightLogo: 1, updatedBy: req.authUser!.id, updatedAt: now }
              : { customImagePath: relPath, mode: 'custom_image', updatedBy: req.authUser!.id, updatedAt: now };
        const [row] = await db.update(letterheads).set(setPayload).where(eq(letterheads.id, id)).returning();
        return row;
      }, 'Gagal menyimpan gambar kop surat.');

      if (!updated) {
        res.status(404).json({ error: 'Kop surat tidak ditemukan.' });
        return;
      }

      res.json({ item: mapLetterheadRow(updated), path: relPath, message: 'Logo kop surat berhasil diunggah.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

masterDataRouter.delete('/letterheads/:id', requireAuth, requirePermission('letterheads.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(letterheads).where(eq(letterheads.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari kop surat.');
    if (!existing) {
      res.status(404).json({ error: 'Kop surat tidak ditemukan.' });
      return;
    }
    if (existing.code === 'kop_surat_1' || existing.code === 'kop_surat_2') {
      res.status(400).json({ error: 'Kop Surat 1 dan Kop Surat 2 adalah kop resmi bawaan dan tidak dapat dihapus.' });
      return;
    }
    await safeDbQuery(async () => {
      await db.delete(letterheads).where(eq(letterheads.id, id));
    }, 'Gagal menghapus kop surat.');
    res.json({ ok: true, message: 'Kop surat berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Publicly safe route to serve letterhead logo assets in <img>
masterDataRouter.get('/letterhead-asset/:id/:slot', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const slot = String(req.params.slot || 'left');
    const row = await safeDbQuery(async () => {
      const rows = await db.select().from(letterheads).where(eq(letterheads.id, id)).limit(1);
      return rows[0];
    }, 'Gagal memuat aset kop surat.');
    if (!row) {
      res.status(404).end();
      return;
    }
    const target = slot === 'right' ? row.rightLogoPath : slot === 'custom' ? row.customImagePath : row.leftLogoPath;
    if (!target) {
      res.status(404).end();
      return;
    }
    if (target.startsWith('/assets/')) {
      const p = path.join(APP_ROOT, 'public', target.slice(1));
      if (fs.existsSync(p)) {
        res.sendFile(p);
        return;
      }
    } else if (target.startsWith('uploads/')) {
      const stored = await getStoredFileBuffer(target);
      if (stored) {
        res.setHeader('Content-Type', stored.mimeType || 'image/png');
        res.send(stored.buffer);
        return;
      }
      const p = resolveSafeStoragePath(UPLOADS_DIR, target.replace(/^uploads\//, ''));
      if (fs.existsSync(p)) {
        res.sendFile(p);
        return;
      }
    }
    res.status(404).end();
  } catch {
    res.status(404).end();
  }
});
