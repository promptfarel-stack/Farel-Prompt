import { Router } from 'express';
import { and, asc, desc, eq, inArray, like } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  academicYears,
  classes,
  schoolHolidays,
  students,
  subjectAttendanceRecords,
  subjectAttendanceSessions,
  subjects,
  teachersStaff,
  teacherSubjectAssignments,
} from '../../src/db/schema.ts';
import { getClientIp, getSchoolSettingsMap, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { buildSubjectAttendanceExcelBuffer } from '../services/excelService.ts';
import { generateSubjectAttendancePdf } from '../services/pdfService.ts';
import { calculateSubjectStudentRecap, findHolidayForDate, type HolidayRuleInput } from '../utils/attendanceCalculations.ts';
import { formatIndonesianMonthYear, getJakartaDateISO, getJakartaNowISO, type AttendanceStatus } from '../utils/domain.ts';

export const subjectAttendanceRouter = Router();

function parseClassIdsJson(raw: string | null | undefined): number[] {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.map(Number).filter(Number.isFinite) : [];
  } catch {
    return [];
  }
}

async function getHolidayRules(): Promise<HolidayRuleInput[]> {
  const rows = await db.select().from(schoolHolidays);
  return rows.map((h) => ({
    id: h.id,
    title: h.title,
    startDate: h.startDate,
    endDate: h.endDate,
    holidayType: h.holidayType,
    scope: h.scope,
    classIds: parseClassIdsJson(h.classIdsJson),
  }));
}

subjectAttendanceRouter.get('/options', requireAuth, requirePermission('attendance.subject.view'), async (req, res) => {
  try {
    const auth = req.authUser!;
    const data = await safeDbQuery(async () => {
      const [ayRows, classRows, subjRows, teacherRows, assignRows] = await Promise.all([
        db.select().from(academicYears).orderBy(desc(academicYears.isActive), desc(academicYears.name)),
        db
          .select({
            id: classes.id,
            name: classes.name,
            grade_level: classes.gradeLevel,
            academic_year_id: classes.academicYearId,
          })
          .from(classes)
          .orderBy(asc(classes.gradeLevel), asc(classes.name)),
        db
          .select({ id: subjects.id, code: subjects.code, name: subjects.name, category: subjects.category })
          .from(subjects)
          .where(eq(subjects.isActive, 1))
          .orderBy(asc(subjects.name)),
        db
          .select({
            id: teachersStaff.id,
            full_name: teachersStaff.fullName,
            nip: teachersStaff.nip,
            category: teachersStaff.category,
          })
          .from(teachersStaff)
          .where(eq(teachersStaff.isActive, 1))
          .orderBy(asc(teachersStaff.fullName)),
        db
          .select({
            id: teacherSubjectAssignments.id,
            teacher_id: teacherSubjectAssignments.teacherId,
            subject_id: teacherSubjectAssignments.subjectId,
            class_id: teacherSubjectAssignments.classId,
            academic_year_id: teacherSubjectAssignments.academicYearId,
            semester: teacherSubjectAssignments.semester,
            day_of_week: teacherSubjectAssignments.dayOfWeek,
            time_slot: teacherSubjectAssignments.timeSlot,
          })
          .from(teacherSubjectAssignments)
          .where(eq(teacherSubjectAssignments.isActive, 1)),
      ]);

      const myAssignments = auth.teacherStaffId
        ? assignRows.filter((a) => a.teacher_id === auth.teacherStaffId)
        : [];

      return {
        academic_years: ayRows.map((a) => ({
          id: a.id,
          name: a.name,
          active_semester: a.activeSemester,
          is_active: a.isActive,
        })),
        classes: classRows,
        subjects: subjRows,
        teachers: teacherRows,
        assignments: assignRows,
        myAssignments,
      };
    }, 'Gagal memuat opsi absensi mata pelajaran.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

subjectAttendanceRouter.get('/session', requireAuth, requirePermission('attendance.subject.view'), async (req, res) => {
  try {
    const subjectId = Number(req.query.subject_id);
    const classId = Number(req.query.class_id);
    const academicYearId = Number(req.query.academic_year_id);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const sessionDate = String(req.query.date || getJakartaDateISO()).trim();
    const teachingHour = String(req.query.teaching_hour || '1-2').trim();

    if (!subjectId || !classId || !academicYearId) {
      res.status(400).json({ error: 'Mata pelajaran, kelas, dan tahun ajaran wajib dipilih.' });
      return;
    }

    const data = await safeDbQuery(async () => {
      const [studentList, sessionRows, holidayRules] = await Promise.all([
        db
          .select({
            id: students.id,
            nis: students.nis,
            nisn: students.nisn,
            full_name: students.fullName,
            gender: students.gender,
          })
          .from(students)
          .where(and(eq(students.classId, classId), eq(students.status, 'Aktif')))
          .orderBy(asc(students.fullName)),
        db
          .select()
          .from(subjectAttendanceSessions)
          .where(
            and(
              eq(subjectAttendanceSessions.subjectId, subjectId),
              eq(subjectAttendanceSessions.classId, classId),
              eq(subjectAttendanceSessions.academicYearId, academicYearId),
              eq(subjectAttendanceSessions.semester, semester),
              eq(subjectAttendanceSessions.sessionDate, sessionDate),
              eq(subjectAttendanceSessions.teachingHour, teachingHour),
            ),
          )
          .limit(1),
        getHolidayRules(),
      ]);

      const holidayMatch = findHolidayForDate(sessionDate, classId, holidayRules);
      const session = sessionRows[0];
      const recMap = new Map<number, { status: AttendanceStatus; note: string | null }>();

      if (session) {
        const recs = await db
          .select({
            studentId: subjectAttendanceRecords.studentId,
            status: subjectAttendanceRecords.status,
            note: subjectAttendanceRecords.note,
          })
          .from(subjectAttendanceRecords)
          .where(eq(subjectAttendanceRecords.sessionId, session.id));
        for (const r of recs) {
          recMap.set(r.studentId, { status: r.status as AttendanceStatus, note: r.note });
        }
      }

      return {
        holiday: holidayMatch ? { title: holidayMatch.title, type: holidayMatch.holidayType } : null,
        session: session
          ? {
              id: session.id,
              teacher_id: session.teacherId,
              subject_id: session.subjectId,
              class_id: session.classId,
              academic_year_id: session.academicYearId,
              semester: session.semester,
              session_date: session.sessionDate,
              teaching_hour: session.teachingHour,
              topic: session.topic,
              notes: session.notes,
              recorded_by_name: session.recordedByName,
              updated_at: session.updatedAt,
            }
          : null,
        is_saved: Boolean(session),
        students: studentList.map((s) => ({
          ...s,
          status: recMap.get(s.id)?.status ?? null,
          note: recMap.get(s.id)?.note ?? '',
        })),
      };
    }, 'Gagal memuat sesi absensi mata pelajaran.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

subjectAttendanceRouter.post('/session', requireAuth, requirePermission('attendance.subject.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const subjectId = Number(b.subject_id);
    const classId = Number(b.class_id);
    const academicYearId = Number(b.academic_year_id);
    const semester = b.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const sessionDate = String(b.session_date || getJakartaDateISO()).trim();
    const teachingHour = String(b.teaching_hour || '1-2').trim();
    const teacherId = b.teacher_id ? Number(b.teacher_id) : req.authUser?.teacherStaffId || null;
    const topic = b.topic ? String(b.topic).trim() : null;
    const notes = b.notes ? String(b.notes).trim() : null;
    const records = Array.isArray(b.records) ? b.records : [];

    if (!subjectId || !classId || !academicYearId || !sessionDate) {
      res.status(400).json({ error: 'Mata pelajaran, kelas, tahun ajaran, dan tanggal pertemuan wajib diisi.' });
      return;
    }

    const now = getJakartaNowISO();
    const outcome = await safeDbQuery(async () => {
      return db.transaction(async (tx) => {
        const existingRows = await tx
          .select({ id: subjectAttendanceSessions.id })
          .from(subjectAttendanceSessions)
          .where(
            and(
              eq(subjectAttendanceSessions.subjectId, subjectId),
              eq(subjectAttendanceSessions.classId, classId),
              eq(subjectAttendanceSessions.academicYearId, academicYearId),
              eq(subjectAttendanceSessions.semester, semester),
              eq(subjectAttendanceSessions.sessionDate, sessionDate),
              eq(subjectAttendanceSessions.teachingHour, teachingHour),
            ),
          )
          .limit(1);

        let sessionId: number;
        const existed = Boolean(existingRows[0]);
        if (existingRows[0]) {
          sessionId = existingRows[0].id;
          await tx
            .update(subjectAttendanceSessions)
            .set({
              teacherId,
              topic,
              notes,
              recordedBy: req.authUser!.id,
              recordedByName: req.authUser!.fullName,
              updatedAt: now,
            })
            .where(eq(subjectAttendanceSessions.id, sessionId));
        } else {
          const [ins] = await tx
            .insert(subjectAttendanceSessions)
            .values({
              teacherId,
              subjectId,
              classId,
              academicYearId,
              semester,
              sessionDate,
              teachingHour,
              topic,
              notes,
              recordedBy: req.authUser!.id,
              recordedByName: req.authUser!.fullName,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: subjectAttendanceSessions.id });
          sessionId = ins.id;
        }

        for (const rec of records) {
          const st = String(rec.status || '').toUpperCase();
          if (!['H', 'S', 'I', 'A'].includes(st)) continue;
          const studentId = Number(rec.student_id);
          if (!studentId) continue;
          const noteVal = rec.note ? String(rec.note).trim() : null;
          await tx
            .insert(subjectAttendanceRecords)
            .values({
              sessionId,
              studentId,
              status: st,
              note: noteVal,
              updatedBy: req.authUser!.id,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [subjectAttendanceRecords.sessionId, subjectAttendanceRecords.studentId],
              set: {
                status: st,
                note: noteVal,
                updatedBy: req.authUser!.id,
                updatedAt: now,
              },
            });
        }

        return { sessionId, existed };
      });
    }, 'Gagal menyimpan absensi mata pelajaran.');

    await logActivity({
      user: req.authUser,
      action: `${outcome.existed ? 'Mengubah' : 'Menyimpan'} absensi mapel (${sessionDate} jam ${teachingHour})`,
      module: 'Absensi Mapel',
      entityType: 'subject_attendance_session',
      entityId: outcome.sessionId,
      details: topic || `${records.length} siswa`,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, session_id: outcome.sessionId, message: 'Absensi mata pelajaran berhasil disimpan.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

async function buildSubjectRecapData(params: {
  subjectId: number;
  classId: number;
  academicYearId: number;
  semester: string;
  month?: number;
  year?: number;
}) {
  return safeDbQuery(async () => {
    const conds = [
      eq(subjectAttendanceSessions.subjectId, params.subjectId),
      eq(subjectAttendanceSessions.classId, params.classId),
      eq(subjectAttendanceSessions.academicYearId, params.academicYearId),
      eq(subjectAttendanceSessions.semester, params.semester),
    ];
    if (params.year && params.month) {
      const ym = `${params.year}-${String(params.month).padStart(2, '0')}`;
      conds.push(like(subjectAttendanceSessions.sessionDate, `${ym}%`));
    }

    const [studentList, sessions, classRows, subjRows, ayRows] = await Promise.all([
      db
        .select({ id: students.id, nis: students.nis, full_name: students.fullName, gender: students.gender })
        .from(students)
        .where(and(eq(students.classId, params.classId), eq(students.status, 'Aktif')))
        .orderBy(asc(students.fullName)),
      db
        .select()
        .from(subjectAttendanceSessions)
        .where(and(...conds))
        .orderBy(asc(subjectAttendanceSessions.sessionDate), asc(subjectAttendanceSessions.teachingHour)),
      db.select().from(classes).where(eq(classes.id, params.classId)).limit(1),
      db.select().from(subjects).where(eq(subjects.id, params.subjectId)).limit(1),
      db.select().from(academicYears).where(eq(academicYears.id, params.academicYearId)).limit(1),
    ]);

    const sessionIds = sessions.map((s) => s.id);
    const recLookup = new Map<string, AttendanceStatus>();
    if (sessionIds.length > 0) {
      const recs = await db
        .select({
          sessionId: subjectAttendanceRecords.sessionId,
          studentId: subjectAttendanceRecords.studentId,
          status: subjectAttendanceRecords.status,
        })
        .from(subjectAttendanceRecords)
        .where(inArray(subjectAttendanceRecords.sessionId, sessionIds));
      for (const r of recs) {
        recLookup.set(`${r.sessionId}:${r.studentId}`, r.status as AttendanceStatus);
      }
    }

    let teacherName = '';
    const firstTeacherId = sessions.find((s) => s.teacherId)?.teacherId;
    if (firstTeacherId) {
      const tRows = await db.select({ fullName: teachersStaff.fullName }).from(teachersStaff).where(eq(teachersStaff.id, firstTeacherId)).limit(1);
      teacherName = tRows[0]?.fullName || '';
    }

    const totalMeetings = sessions.length;
    const rows = studentList.map((stu) => {
      const sessionMap: Record<number, AttendanceStatus | null> = {};
      const marks: Array<AttendanceStatus | null> = [];
      for (const ses of sessions) {
        const st = recLookup.get(`${ses.id}:${stu.id}`) ?? null;
        sessionMap[ses.id] = st;
        marks.push(st);
      }
      const recap = calculateSubjectStudentRecap(totalMeetings, marks);
      return {
        student_id: stu.id,
        nis: stu.nis,
        full_name: stu.full_name,
        gender: stu.gender,
        sessionMap,
        ...recap,
      };
    });

    return {
      totalMeetings,
      sessions: sessions.map((s) => ({
        id: s.id,
        session_date: s.sessionDate,
        teaching_hour: s.teachingHour,
        topic: s.topic,
        recorded_by_name: s.recordedByName,
      })),
      classInfo: classRows[0] ? { id: classRows[0].id, name: classRows[0].name } : null,
      subjectInfo: subjRows[0] ? { id: subjRows[0].id, code: subjRows[0].code, name: subjRows[0].name } : null,
      academicYearName: ayRows[0]?.name || '2026/2027',
      semester: params.semester,
      teacherName: teacherName || sessions[0]?.recordedByName || '-',
      rows,
    };
  }, 'Gagal memuat rekap absensi mata pelajaran.');
}

subjectAttendanceRouter.get('/recap', requireAuth, requirePermission('attendance.subject.view'), async (req, res) => {
  try {
    const subjectId = Number(req.query.subject_id);
    const classId = Number(req.query.class_id);
    const academicYearId = Number(req.query.academic_year_id);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const month = req.query.month ? Number(req.query.month) : undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;

    if (!subjectId || !classId || !academicYearId) {
      res.status(400).json({ error: 'Mata pelajaran, kelas, dan tahun ajaran wajib dipilih.' });
      return;
    }

    const recap = await buildSubjectRecapData({ subjectId, classId, academicYearId, semester, month, year });
    res.json(recap);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

subjectAttendanceRouter.get('/export-excel', requireAuth, requirePermission('attendance.subject.view'), async (req, res) => {
  try {
    const subjectId = Number(req.query.subject_id);
    const classId = Number(req.query.class_id);
    const academicYearId = Number(req.query.academic_year_id);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const month = req.query.month ? Number(req.query.month) : undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;

    if (!subjectId || !classId || !academicYearId) {
      res.status(400).json({ error: 'Mata pelajaran, kelas, dan tahun ajaran wajib dipilih.' });
      return;
    }

    const [settings, recap] = await Promise.all([
      getSchoolSettingsMap(),
      buildSubjectRecapData({ subjectId, classId, academicYearId, semester, month, year }),
    ]);

    const periodLabel = year && month ? formatIndonesianMonthYear(year, month) : `Semester ${semester}`;
    const buffer = await buildSubjectAttendanceExcelBuffer({
      settings,
      subjectName: recap.subjectInfo?.name || 'Mata Pelajaran',
      className: recap.classInfo?.name || '-',
      teacherName: recap.teacherName,
      academicYearName: recap.academicYearName,
      semester,
      periodLabel,
      sessions: recap.sessions,
      rows: recap.rows,
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="absensi_mapel_${recap.subjectInfo?.code || subjectId}_${recap.classInfo?.name || classId}.xlsx"`,
    );
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

subjectAttendanceRouter.get('/export-pdf', requireAuth, requirePermission('attendance.subject.view'), async (req, res) => {
  try {
    const subjectId = Number(req.query.subject_id);
    const classId = Number(req.query.class_id);
    const academicYearId = Number(req.query.academic_year_id);
    const semester = req.query.semester === 'Genap' ? 'Genap' : 'Ganjil';
    const month = req.query.month ? Number(req.query.month) : undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;

    if (!subjectId || !classId || !academicYearId) {
      res.status(400).json({ error: 'Mata pelajaran, kelas, dan tahun ajaran wajib dipilih.' });
      return;
    }

    const [settings, recap] = await Promise.all([
      getSchoolSettingsMap(),
      buildSubjectRecapData({ subjectId, classId, academicYearId, semester, month, year }),
    ]);

    const periodLabel = year && month ? formatIndonesianMonthYear(year, month) : `Semester ${semester}`;
    const pdfBuffer = await generateSubjectAttendancePdf(
      {
        subjectName: recap.subjectInfo?.name || 'Mata Pelajaran',
        className: recap.classInfo?.name || '-',
        teacherName: recap.teacherName,
        academicYearName: recap.academicYearName,
        semester,
        periodLabel,
        sessions: recap.sessions,
        rows: recap.rows,
      },
      settings,
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Daftar_Hadir_Mapel_${recap.subjectInfo?.code || subjectId}_${recap.classInfo?.name || classId}.pdf"`,
    );
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
