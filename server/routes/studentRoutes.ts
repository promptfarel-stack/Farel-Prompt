import { Router } from 'express';
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import { academicYears, classes, studentClassHistory, students } from '../../src/db/schema.ts';
import { getClientIp, getSchoolSettingsMap, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import {
  buildStudentImportTemplateBuffer,
  buildStudentsExportBuffer,
  parseAndValidateStudentExcel,
} from '../services/excelService.ts';
import {
  canAccessClass,
  getJakartaNowISO,
  resolveAllowedClassScope,
  validateNisNisn,
} from '../utils/domain.ts';
import { uploadExcelFile } from '../utils/upload.ts';

export const studentRouter = Router();

studentRouter.get('/academic-years', requireAuth, requirePermission('students.view'), async (_req, res) => {
  try {
    const years = await safeDbQuery(async () => {
      const rows = await db.select().from(academicYears).orderBy(desc(academicYears.name));
      return rows.map((y) => ({
        id: y.id,
        name: y.name,
        active_semester: y.activeSemester,
        is_active: y.isActive,
        start_date: y.startDate,
        end_date: y.endDate,
        created_at: y.createdAt,
        updated_at: y.updatedAt,
      }));
    }, 'Gagal memuat daftar tahun ajaran.');
    res.json({ academic_years: years });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.post('/academic-years', requireAuth, requirePermission('settings.manage'), async (req, res) => {
  try {
    const { name, active_semester, is_active } = req.body ?? {};
    const cleanName = String(name || '').trim();
    const sem = active_semester === 'Genap' ? 'Genap' : 'Ganjil';
    if (!cleanName) {
      res.status(400).json({ error: 'Nama tahun ajaran wajib diisi (contoh: 2026/2027).' });
      return;
    }

    const dup = await safeDbQuery(async () => {
      return db
        .select({ id: academicYears.id })
        .from(academicYears)
        .where(eq(academicYears.name, cleanName))
        .limit(1);
    }, 'Gagal memeriksa tahun ajaran.');

    if (dup.length > 0) {
      res.status(409).json({ error: `Tahun ajaran "${cleanName}" sudah ada.` });
      return;
    }

    const now = getJakartaNowISO();
    const newAyId = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        if (is_active) {
          await tx.update(academicYears).set({ isActive: 0 });
        }
        const [inserted] = await tx
          .insert(academicYears)
          .values({
            name: cleanName,
            activeSemester: sem,
            isActive: is_active ? 1 : 0,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: academicYears.id });

        if (req.body?.auto_create_classes) {
          const classRows = [];
          for (let g = 1; g <= 6; g++) {
            for (const s of ['A', 'B']) {
              classRows.push({
                name: `${g}${s}`,
                gradeLevel: g,
                academicYearId: inserted.id,
                homeroomTeacher: `Wali Kelas ${g}${s}`,
                createdAt: now,
                updatedAt: now,
              });
            }
          }
          await tx.insert(classes).values(classRows).onConflictDoNothing();
        }
        return inserted.id;
      });
    }, 'Gagal menambahkan tahun ajaran.');

    await logActivity({
      user: req.authUser,
      action: `Menambah tahun ajaran ${cleanName}`,
      module: 'Pengaturan Akademik',
      entityType: 'academic_year',
      entityId: newAyId,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ id: newAyId, message: 'Tahun ajaran berhasil ditambahkan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.put('/academic-years/:id/activate', requireAuth, requirePermission('settings.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const semester = req.body?.active_semester === 'Genap' ? 'Genap' : 'Ganjil';
    const row = await safeDbQuery(async () => {
      const rows = await db.select({ name: academicYears.name }).from(academicYears).where(eq(academicYears.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari tahun ajaran.');

    if (!row) {
      res.status(404).json({ error: 'Tahun ajaran tidak ditemukan.' });
      return;
    }

    const now = getJakartaNowISO();
    await safeDbQuery(async () => {
      await db.transaction(async (tx) => {
        await tx.update(academicYears).set({ isActive: 0 });
        await tx
          .update(academicYears)
          .set({ isActive: 1, activeSemester: semester, updatedAt: now })
          .where(eq(academicYears.id, id));
      });
    }, 'Gagal mengaktifkan tahun ajaran.');

    await logActivity({
      user: req.authUser,
      action: `Mengaktifkan tahun ajaran ${row.name} (${semester})`,
      module: 'Pengaturan Akademik',
      entityType: 'academic_year',
      entityId: id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: `Tahun ajaran ${row.name} (${semester}) diaktifkan.` });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.get('/classes', requireAuth, requirePermission('students.view'), async (req, res) => {
  try {
    const academicYearId = req.query.academic_year_id ? Number(req.query.academic_year_id) : null;
    const scope = resolveAllowedClassScope(req.authUser!);
    if (scope.restricted && scope.allowedClassIds.length === 0) {
      res.json({ classes: [] });
      return;
    }

    const rows = await safeDbQuery(async () => {
      const classConditions = [];
      if (academicYearId) classConditions.push(eq(classes.academicYearId, academicYearId));
      if (scope.restricted) classConditions.push(inArray(classes.id, scope.allowedClassIds));

      const classRows = await db
        .select({
          id: classes.id,
          name: classes.name,
          grade_level: classes.gradeLevel,
          academic_year_id: classes.academicYearId,
          academic_year_name: academicYears.name,
          academic_year_active: academicYears.isActive,
          homeroom_teacher: classes.homeroomTeacher,
          homeroom_nip: classes.homeroomNip,
          created_at: classes.createdAt,
          updated_at: classes.updatedAt,
        })
        .from(classes)
        .innerJoin(academicYears, eq(academicYears.id, classes.academicYearId))
        .where(classConditions.length > 0 ? and(...classConditions) : undefined)
        .orderBy(desc(academicYears.isActive), asc(classes.gradeLevel), asc(classes.name));

      const countRows = await db
        .select({
          classId: students.classId,
          cnt: count(),
        })
        .from(students)
        .where(eq(students.status, 'Aktif'))
        .groupBy(students.classId);

      const countMap = new Map<number, number>();
      for (const c of countRows) {
        if (c.classId !== null) countMap.set(c.classId, c.cnt);
      }

      return classRows.map((c) => ({
        id: c.id,
        name: c.name,
        grade_level: c.grade_level,
        academic_year_id: c.academic_year_id,
        academic_year_name: c.academic_year_name,
        homeroom_teacher: c.homeroom_teacher,
        homeroom_nip: c.homeroom_nip,
        student_count: countMap.get(c.id) || 0,
        created_at: c.created_at,
        updated_at: c.updated_at,
      }));
    }, 'Gagal memuat daftar kelas.');

    res.json({ classes: rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.post('/classes', requireAuth, requirePermission('students.manage'), async (req, res) => {
  try {
    const { name, grade_level, academic_year_id, homeroom_teacher } = req.body ?? {};
    const cleanName = String(name || '').trim();
    const grade = Number(grade_level || 1);
    const ayId = Number(academic_year_id);
    if (!cleanName || !ayId) {
      res.status(400).json({ error: 'Nama kelas dan tahun ajaran wajib diisi.' });
      return;
    }

    const dup = await safeDbQuery(async () => {
      return db
        .select({ id: classes.id })
        .from(classes)
        .where(and(eq(classes.name, cleanName), eq(classes.academicYearId, ayId)))
        .limit(1);
    }, 'Gagal memeriksa duplikasi kelas.');

    if (dup.length > 0) {
      res.status(409).json({ error: `Kelas ${cleanName} sudah ada pada tahun ajaran tersebut.` });
      return;
    }

    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(classes)
        .values({
          name: cleanName,
          gradeLevel: grade,
          academicYearId: ayId,
          homeroomTeacher: homeroom_teacher ? String(homeroom_teacher).trim() : null,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: classes.id });
      return row;
    }, 'Gagal membuat kelas baru.');

    res.status(201).json({ id: inserted.id, message: `Kelas ${cleanName} berhasil dibuat.` });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.get('/import-template', requireAuth, requirePermission('students.view'), async (_req, res) => {
  const buf = await buildStudentImportTemplateBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="template_impor_siswa_sddk04.xlsx"');
  res.send(buf);
});

studentRouter.post(
  '/import-preview',
  requireAuth,
  requirePermission('students.manage'),
  uploadExcelFile.single('file'),
  async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Pilih file Excel (.xlsx) untuk diimpor.' });
        return;
      }

      const lookup = await safeDbQuery(async () => {
        const [stuRows, ayRows, clsRows] = await Promise.all([
          db.select({ nis: students.nis, nisn: students.nisn }).from(students),
          db.select({ id: academicYears.id, name: academicYears.name, is_active: academicYears.isActive }).from(academicYears),
          db.select({ id: classes.id, name: classes.name, academic_year_id: classes.academicYearId }).from(classes),
        ]);
        return {
          existingNis: new Set(stuRows.map((r) => r.nis.toLowerCase())),
          existingNisn: new Set(stuRows.filter((r) => r.nisn).map((r) => String(r.nisn))),
          academicYears: ayRows,
          classes: clsRows,
        };
      }, 'Gagal memuat data referensi impor siswa.');

      const preview = await parseAndValidateStudentExcel(req.file.buffer, lookup);
      res.json(preview);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  },
);

studentRouter.post('/import-commit', requireAuth, requirePermission('students.manage'), async (req, res) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) {
      res.status(400).json({ error: 'Tidak ada baris data valid untuk disimpan.' });
      return;
    }

    const now = getJakartaNowISO();

    const outcome = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        const activeAyRows = await tx
          .select({ id: academicYears.id })
          .from(academicYears)
          .where(eq(academicYears.isActive, 1))
          .limit(1);
        const activeAy = activeAyRows[0];

        const existingStu = await tx.select({ nis: students.nis, nisn: students.nisn }).from(students);
        const usedNis = new Set(existingStu.map((s) => s.nis.toLowerCase()));
        const usedNisn = new Set(existingStu.filter((s) => s.nisn).map((s) => String(s.nisn)));

        const allClasses = await tx.select({ id: classes.id, name: classes.name, academicYearId: classes.academicYearId }).from(classes);
        const classCache = new Map<string, number>();
        for (const c of allClasses) {
          classCache.set(`${c.academicYearId}:${c.name.toLowerCase()}`, c.id);
        }

        let inserted = 0;
        const createdClasses: string[] = [];
        const failed: Array<{ rowNumber: number; nis: string; error: string }> = [];

        for (const r of rows) {
          if (!r.valid) {
            failed.push({ rowNumber: r.rowNumber, nis: r.nis, error: (r.errors || []).join('; ') });
            continue;
          }

          const nisClean = String(r.nis || '').trim();
          const nisnClean = r.nisn ? String(r.nisn).trim() : null;

          if (usedNis.has(nisClean.toLowerCase())) {
            failed.push({ rowNumber: r.rowNumber, nis: nisClean, error: `NIS ${nisClean} sudah terdaftar.` });
            continue;
          }
          if (nisnClean && usedNisn.has(nisnClean)) {
            failed.push({ rowNumber: r.rowNumber, nis: nisClean, error: `NISN ${nisnClean} sudah terdaftar.` });
            continue;
          }

          const ayId = r.academic_year_id ? Number(r.academic_year_id) : (activeAy?.id ?? null);
          let classId = r.class_id ? Number(r.class_id) : null;
          const className = String(r.class_name || '').trim();

          if (!classId && className && ayId) {
            const cacheKey = `${ayId}:${className.toLowerCase()}`;
            if (classCache.has(cacheKey)) {
              classId = classCache.get(cacheKey)!;
            } else {
              const gradeMatch = /^(\d+)/.exec(className);
              const gradeLevel = gradeMatch ? Math.min(6, Math.max(1, Number(gradeMatch[1]))) : 1;
              const [newCls] = await tx
                .insert(classes)
                .values({
                  name: className,
                  gradeLevel,
                  academicYearId: ayId,
                  homeroomTeacher: `Wali Kelas ${className}`,
                  createdAt: now,
                  updatedAt: now,
                })
                .returning({ id: classes.id });
              classId = newCls.id;
              classCache.set(cacheKey, classId);
              createdClasses.push(className);
            }
          }

          await tx.insert(students).values({
            nis: nisClean,
            nisn: nisnClean,
            fullName: String(r.full_name).trim(),
            gender: r.gender === 'P' ? 'P' : 'L',
            birthPlace: r.birth_place || null,
            birthDate: r.birth_date || null,
            classId,
            academicYearId: ayId,
            parentName: r.parent_name || null,
            address: r.address || null,
            parentPhone: r.parent_phone || null,
            status: 'Aktif',
            isDemo: 0,
            createdAt: now,
            updatedAt: now,
          });
          usedNis.add(nisClean.toLowerCase());
          if (nisnClean) usedNisn.add(nisnClean);
          inserted++;
        }

        return { inserted, failed, createdClasses };
      });
    }, 'Gagal menyimpan data impor siswa.');

    await logActivity({
      user: req.authUser,
      action: `Mengimpor ${outcome.inserted} data siswa dari Excel`,
      module: 'Data Siswa',
      entityType: 'student_import',
      details:
        `Berhasil: ${outcome.inserted}, Gagal: ${outcome.failed.length}` +
        (outcome.createdClasses.length > 0 ? `, Kelas baru: ${outcome.createdClasses.join(', ')}` : ''),
      ipAddress: getClientIp(req),
    });

    const extra = outcome.createdClasses.length > 0 ? ` Kelas baru dibuat: ${outcome.createdClasses.join(', ')}.` : '';
    res.json({
      inserted: outcome.inserted,
      failedCount: outcome.failed.length,
      failed: outcome.failed,
      createdClasses: outcome.createdClasses,
      message: `${outcome.inserted} siswa berhasil diimpor.${extra}`,
    });
  } catch (err) {
    res.status(500).json({ error: `Gagal menyimpan data impor siswa: ${(err as Error).message}` });
  }
});

studentRouter.get('/export-excel', requireAuth, requirePermission('students.view'), async (req, res) => {
  try {
    const classId = req.query.class_id ? Number(req.query.class_id) : null;
    const ayId = req.query.academic_year_id ? Number(req.query.academic_year_id) : null;
    const status = String(req.query.status || '').trim();
    const scope = resolveAllowedClassScope(req.authUser!);

    if (classId && !canAccessClass(req.authUser!, classId)) {
      res.status(403).json({ error: 'Anda tidak memiliki akses ke data siswa kelas ini.' });
      return;
    }

    const conditions = [];
    if (scope.restricted) {
      if (scope.allowedClassIds.length === 0) {
        res.status(403).json({ error: 'Akun Guru Anda belum ditugaskan ke kelas mana pun.' });
        return;
      }
      conditions.push(inArray(students.classId, scope.allowedClassIds));
    }
    if (classId) conditions.push(eq(students.classId, classId));
    if (ayId) conditions.push(eq(students.academicYearId, ayId));
    if (status) conditions.push(eq(students.status, status));
    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

    const rows = await safeDbQuery(async () => {
      return db
        .select({
          nis: students.nis,
          nisn: students.nisn,
          full_name: students.fullName,
          gender: students.gender,
          birth_place: students.birthPlace,
          birth_date: students.birthDate,
          class_name: classes.name,
          academic_year_name: academicYears.name,
          parent_name: students.parentName,
          parent_phone: students.parentPhone,
          address: students.address,
          status: students.status,
        })
        .from(students)
        .leftJoin(classes, eq(classes.id, students.classId))
        .leftJoin(academicYears, eq(academicYears.id, students.academicYearId))
        .where(whereExpr)
        .orderBy(asc(classes.gradeLevel), asc(classes.name), asc(students.fullName));
    }, 'Gagal mengekspor data siswa.');

    const settings = await getSchoolSettingsMap();
    const buf = await buildStudentsExportBuffer(rows, settings, status || 'Semua Status');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="data_siswa_sddk04.xlsx"');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.get('/', requireAuth, requirePermission('students.view'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const classId = req.query.class_id ? Number(req.query.class_id) : null;
    const ayId = req.query.academic_year_id ? Number(req.query.academic_year_id) : null;
    const status = String(req.query.status || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    const offset = (page - 1) * limit;
    const scope = resolveAllowedClassScope(req.authUser!);

    if (classId && !canAccessClass(req.authUser!, classId)) {
      res.status(403).json({ error: 'Anda tidak memiliki akses untuk melihat siswa dari kelas lain.' });
      return;
    }

    if (scope.restricted && scope.allowedClassIds.length === 0) {
      res.json({ items: [], total: 0, page, limit, totalPages: 1 });
      return;
    }

    const conditions = [];
    if (scope.restricted) {
      conditions.push(inArray(students.classId, scope.allowedClassIds));
    }
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          ilike(students.fullName, pat),
          ilike(students.nis, pat),
          ilike(students.nisn, pat),
          ilike(classes.name, pat),
        ),
      );
    }
    if (classId) conditions.push(eq(students.classId, classId));
    if (ayId) conditions.push(eq(students.academicYearId, ayId));
    if (status) conditions.push(eq(students.status, status));

    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

    const data = await safeDbQuery(async () => {
      const [{ value: total }] = await db
        .select({ value: count() })
        .from(students)
        .leftJoin(classes, eq(classes.id, students.classId))
        .where(whereExpr);

      const items = await db
        .select({
          id: students.id,
          nis: students.nis,
          nisn: students.nisn,
          full_name: students.fullName,
          gender: students.gender,
          birth_place: students.birthPlace,
          birth_date: students.birthDate,
          class_id: students.classId,
          class_name: classes.name,
          academic_year_id: students.academicYearId,
          academic_year_name: academicYears.name,
          parent_name: students.parentName,
          father_name: students.fatherName,
          mother_name: students.motherName,
          guardian_name: students.guardianName,
          address: students.address,
          parent_phone: students.parentPhone,
          status: students.status,
          created_at: students.createdAt,
          updated_at: students.updatedAt,
        })
        .from(students)
        .leftJoin(classes, eq(classes.id, students.classId))
        .leftJoin(academicYears, eq(academicYears.id, students.academicYearId))
        .where(whereExpr)
        .orderBy(asc(classes.gradeLevel), asc(classes.name), asc(students.fullName))
        .limit(limit)
        .offset(offset);

      return {
        items,
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      };
    }, 'Gagal memuat daftar siswa.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.post('/', requireAuth, requirePermission('students.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const nis = String(b.nis || '').trim();
    const nisn = String(b.nisn || '').trim();
    const fullName = String(b.full_name || '').trim();
    const gender = b.gender === 'P' ? 'P' : 'L';

    const check = validateNisNisn(nis, nisn);
    if (!check.valid) {
      res.status(400).json({ error: check.error });
      return;
    }
    if (!fullName) {
      res.status(400).json({ error: 'Nama lengkap siswa wajib diisi.' });
      return;
    }

    const dupNis = await safeDbQuery(async () => {
      return db.select({ id: students.id }).from(students).where(eq(students.nis, nis)).limit(1);
    }, 'Gagal memeriksa NIS.');
    if (dupNis.length > 0) {
      res.status(409).json({ error: `NIS ${nis} sudah terdaftar.` });
      return;
    }

    if (nisn) {
      const dupNisn = await safeDbQuery(async () => {
        return db
          .select({ id: students.id })
          .from(students)
          .where(and(isNotNull(students.nisn), eq(students.nisn, nisn)))
          .limit(1);
      }, 'Gagal memeriksa NISN.');
      if (dupNisn.length > 0) {
        res.status(409).json({ error: `NISN ${nisn} sudah terdaftar.` });
        return;
      }
    }

    const now = getJakartaNowISO();
    const inserted = await safeDbQuery(async () => {
      const [row] = await db
        .insert(students)
        .values({
          nis,
          nisn: nisn || null,
          fullName,
          gender,
          birthPlace: b.birth_place ? String(b.birth_place).trim() : null,
          birthDate: b.birth_date ? String(b.birth_date).trim() : null,
          classId: b.class_id ? Number(b.class_id) : null,
          academicYearId: b.academic_year_id ? Number(b.academic_year_id) : null,
          parentName: b.parent_name ? String(b.parent_name).trim() : null,
          fatherName: b.father_name ? String(b.father_name).trim() : null,
          motherName: b.mother_name ? String(b.mother_name).trim() : null,
          guardianName: b.guardian_name ? String(b.guardian_name).trim() : null,
          address: b.address ? String(b.address).trim() : null,
          parentPhone: b.parent_phone ? String(b.parent_phone).trim() : null,
          status: String(b.status || 'Aktif'),
          isDemo: 0,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: students.id });
      return row;
    }, 'Gagal menyimpan data siswa.');

    await logActivity({
      user: req.authUser,
      action: `Menambah data siswa "${fullName}"`,
      module: 'Data Siswa',
      entityType: 'student',
      entityId: inserted.id,
      details: `NIS: ${nis}`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ id: inserted.id, message: 'Data siswa berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.put('/:id', requireAuth, requirePermission('students.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(students).where(eq(students.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari siswa.');

    if (!existing) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    const nis = String(b.nis ?? existing.nis).trim();
    const nisn = String(b.nisn ?? existing.nisn ?? '').trim();
    const fullName = String(b.full_name ?? existing.fullName).trim();

    const check = validateNisNisn(nis, nisn);
    if (!check.valid) {
      res.status(400).json({ error: check.error });
      return;
    }

    const dupNis = await safeDbQuery(async () => {
      return db
        .select({ id: students.id })
        .from(students)
        .where(and(eq(students.nis, nis), ne(students.id, id)))
        .limit(1);
    }, 'Gagal memeriksa NIS.');
    if (dupNis.length > 0) {
      res.status(409).json({ error: `NIS ${nis} sudah digunakan siswa lain.` });
      return;
    }

    if (nisn) {
      const dupNisn = await safeDbQuery(async () => {
        return db
          .select({ id: students.id })
          .from(students)
          .where(and(eq(students.nisn, nisn), ne(students.id, id)))
          .limit(1);
      }, 'Gagal memeriksa NISN.');
      if (dupNisn.length > 0) {
        res.status(409).json({ error: `NISN ${nisn} sudah digunakan siswa lain.` });
        return;
      }
    }

    const now = getJakartaNowISO();
    const newClassId = b.class_id !== undefined ? (b.class_id ? Number(b.class_id) : null) : existing.classId;
    const newAyId =
      b.academic_year_id !== undefined ? (b.academic_year_id ? Number(b.academic_year_id) : null) : existing.academicYearId;

    await safeDbQuery(async () => {
      await db.transaction(async (tx) => {
        await tx
          .update(students)
          .set({
            nis,
            nisn: nisn || null,
            fullName,
            gender: b.gender === 'P' ? 'P' : 'L',
            birthPlace:
              b.birth_place !== undefined ? String(b.birth_place || '').trim() || null : existing.birthPlace,
            birthDate:
              b.birth_date !== undefined ? String(b.birth_date || '').trim() || null : existing.birthDate,
            classId: newClassId,
            academicYearId: newAyId,
            parentName:
              b.parent_name !== undefined ? String(b.parent_name || '').trim() || null : existing.parentName,
            fatherName:
              b.father_name !== undefined ? String(b.father_name || '').trim() || null : existing.fatherName,
            motherName:
              b.mother_name !== undefined ? String(b.mother_name || '').trim() || null : existing.motherName,
            guardianName:
              b.guardian_name !== undefined ? String(b.guardian_name || '').trim() || null : existing.guardianName,
            address: b.address !== undefined ? String(b.address || '').trim() || null : existing.address,
            parentPhone:
              b.parent_phone !== undefined ? String(b.parent_phone || '').trim() || null : existing.parentPhone,
            status: String(b.status || existing.status),
            updatedAt: now,
          })
          .where(eq(students.id, id));

        if (existing.classId !== newClassId) {
          await tx.insert(studentClassHistory).values({
            studentId: id,
            fromClassId: existing.classId,
            toClassId: newClassId,
            academicYearId: newAyId,
            actionType: 'Pindah Kelas',
            notes: 'Perubahan kelas siswa',
            changedBy: req.authUser!.id,
            changedAt: now,
          });
        }
      });
    }, 'Gagal memperbarui data siswa.');

    await logActivity({
      user: req.authUser,
      action: `Memperbarui data siswa "${fullName}"`,
      module: 'Data Siswa',
      entityType: 'student',
      entityId: id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: 'Data siswa berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.post('/bulk-action', requireAuth, requirePermission('students.manage'), async (req, res) => {
  try {
    const { student_ids, action_type, target_class_id, target_academic_year_id } = req.body ?? {};
    const ids = Array.isArray(student_ids) ? student_ids.map(Number).filter(Number.isFinite) : [];
    if (ids.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu siswa terlebih dahulu.' });
      return;
    }

    const now = getJakartaNowISO();

    await safeDbQuery(async () => {
      await db.transaction(async (tx) => {
        for (const sid of ids) {
          const rows = await tx
            .select({ classId: students.classId, academicYearId: students.academicYearId })
            .from(students)
            .where(eq(students.id, sid))
            .limit(1);
          const stu = rows[0];
          if (!stu) continue;

          if (action_type === 'graduate') {
            await tx.update(students).set({ status: 'Lulus', updatedAt: now }).where(eq(students.id, sid));
            await tx.insert(studentClassHistory).values({
              studentId: sid,
              fromClassId: stu.classId,
              toClassId: null,
              academicYearId: stu.academicYearId,
              actionType: 'Lulus',
              notes: 'Siswa dinyatakan lulus',
              changedBy: req.authUser!.id,
              changedAt: now,
            });
          } else if (action_type === 'move' || action_type === 'promote') {
            if (!target_class_id) continue;
            const targetAy = target_academic_year_id ? Number(target_academic_year_id) : stu.academicYearId;
            await tx
              .update(students)
              .set({
                classId: Number(target_class_id),
                academicYearId: targetAy,
                updatedAt: now,
              })
              .where(eq(students.id, sid));

            await tx.insert(studentClassHistory).values({
              studentId: sid,
              fromClassId: stu.classId,
              toClassId: Number(target_class_id),
              academicYearId: targetAy,
              actionType: action_type === 'promote' ? 'Naik Kelas' : 'Pindah Kelas',
              notes: `${ids.length} siswa diproses massal`,
              changedBy: req.authUser!.id,
              changedAt: now,
            });
          }
        }
      });
    }, 'Gagal memproses aksi massal siswa.');

    await logActivity({
      user: req.authUser,
      action: `Aksi massal siswa (${action_type}) untuk ${ids.length} siswa`,
      module: 'Data Siswa',
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, message: `Aksi berhasil diterapkan pada ${ids.length} siswa.` });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

studentRouter.delete('/:id', requireAuth, requirePermission('students.delete'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const stu = await safeDbQuery(async () => {
      const rows = await db.select({ fullName: students.fullName }).from(students).where(eq(students.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari siswa.');

    if (!stu) {
      res.status(404).json({ error: 'Siswa tidak ditemukan.' });
      return;
    }

    await safeDbQuery(async () => {
      await db.delete(students).where(eq(students.id, id));
    }, 'Gagal menghapus siswa.');

    await logActivity({
      user: req.authUser,
      action: `Menghapus data siswa "${stu.fullName}"`,
      module: 'Data Siswa',
      entityType: 'student',
      entityId: id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: 'Data siswa berhasil dihapus.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
