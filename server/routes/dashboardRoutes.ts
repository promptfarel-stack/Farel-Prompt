import { Router } from 'express';
import { and, asc, count, desc, eq, gte, inArray } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  academicYears,
  activityLogs,
  archiveCategories,
  archives,
  attendanceRecords,
  attendanceSessions,
  classes,
  incomingLetters,
  outgoingLetters,
  schoolHolidays,
  students,
  teachersStaff,
  users,
} from '../../src/db/schema.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { findHolidayForDate, isWeekendISO, type HolidayRuleInput } from '../utils/attendanceCalculations.ts';
import { getJakartaDateISO, getJakartaDateParts, resolveAllowedClassScope } from '../utils/domain.ts';

export const dashboardRouter = Router();

function parseClassIdsJson(raw: string | null | undefined): number[] {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.map(Number).filter(Number.isFinite) : [];
  } catch {
    return [];
  }
}

dashboardRouter.get('/', requireAuth, requirePermission('dashboard.view'), async (req, res) => {
  try {
    const scope = resolveAllowedClassScope(req.authUser!);
    const todayISO = getJakartaDateISO();
    const { year, month } = getJakartaDateParts();
    const currentYM = `${year}-${String(month).padStart(2, '0')}`;

    const monthLabels: Array<{ ym: string; label: string }> = [];
    const monthNamesShort = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    for (let i = 5; i >= 0; i--) {
      let m = month - i;
      let y = year;
      while (m <= 0) {
        m += 12;
        y -= 1;
      }
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      monthLabels.push({ ym, label: `${monthNamesShort[m - 1]} ${y}` });
    }

    const data = await safeDbQuery(async () => {
      const [{ value: totalArchives }] = await db.select({ value: count() }).from(archives);
      const [{ value: totalIncoming }] = await db.select({ value: count() }).from(incomingLetters);
      const [{ value: totalOutgoing }] = await db.select({ value: count() }).from(outgoingLetters);
      const [{ value: totalTeachersStaff }] = await db
        .select({ value: count() })
        .from(teachersStaff)
        .where(eq(teachersStaff.isActive, 1));
      const totalStudents =
        scope.restricted && scope.allowedClassIds.length === 0
          ? 0
          : (
              await db
                .select({ value: count() })
                .from(students)
                .where(
                  scope.restricted
                    ? and(eq(students.status, 'Aktif'), inArray(students.classId, scope.allowedClassIds))
                    : eq(students.status, 'Aktif'),
                )
            )[0]?.value ?? 0;

      const [{ value: totalUsers }] = await db
        .select({ value: count() })
        .from(users)
        .where(eq(users.isActive, 1));

      // Outgoing letter statuses breakdown
      const outgoingStatuses = await db.select({ status: outgoingLetters.status }).from(outgoingLetters);
      let outgoingDraftCount = 0;
      let outgoingFinalCount = 0;
      for (const o of outgoingStatuses) {
        const statusLower = (o.status || '').toLowerCase();
        if (statusLower === 'draft' || statusLower === 'menunggu persetujuan') outgoingDraftCount++;
        else outgoingFinalCount++;
      }

      // Today's attendance breakdown
      const todayActiveSess =
        scope.restricted && scope.allowedClassIds.length === 0
          ? []
          : await db
              .select({
                id: attendanceSessions.id,
                classId: attendanceSessions.classId,
                isHoliday: attendanceSessions.isHoliday,
              })
              .from(attendanceSessions)
              .where(
                scope.restricted
                  ? and(
                      eq(attendanceSessions.sessionDate, todayISO),
                      inArray(attendanceSessions.classId, scope.allowedClassIds),
                    )
                  : eq(attendanceSessions.sessionDate, todayISO),
              );

      const todaySessionIds = new Set(todayActiveSess.filter((s) => s.isHoliday === 0).map((s) => s.id));
      const filledClassIdsToday = new Set(todayActiveSess.map((s) => s.classId));
      const attTodayMap = new Map<string, number>();
      if (todaySessionIds.size > 0) {
        const recs = await db
          .select({ sessionId: attendanceRecords.sessionId, status: attendanceRecords.status })
          .from(attendanceRecords)
          .where(inArray(attendanceRecords.sessionId, Array.from(todaySessionIds)));
        for (const r of recs) {
          attTodayMap.set(r.status, (attTodayMap.get(r.status) ?? 0) + 1);
        }
      }

      // Holidays & upcoming activities
      const allHolidayRows = await db.select().from(schoolHolidays).orderBy(asc(schoolHolidays.startDate));
      const holidayRules: HolidayRuleInput[] = allHolidayRows.map((h) => ({
        id: h.id,
        title: h.title,
        startDate: h.startDate,
        endDate: h.endDate,
        holidayType: h.holidayType,
        scope: h.scope,
        classIds: parseClassIdsJson(h.classIdsJson),
      }));
      const upcomingHolidays = allHolidayRows
        .filter((h) => h.endDate >= todayISO)
        .slice(0, 5)
        .map((h) => ({
          id: h.id,
          title: h.title,
          start_date: h.startDate,
          end_date: h.endDate,
          holiday_type: h.holidayType,
          scope: h.scope,
        }));
      const todayHoliday = findHolidayForDate(todayISO, null, holidayRules);

      // Monthly letters & archives
      const allIncoming = await db.select({ receivedDate: incomingLetters.receivedDate }).from(incomingLetters);
      const allOutgoing = await db.select({ letterDate: outgoingLetters.letterDate }).from(outgoingLetters);
      const allArchives = await db
        .select({ createdAt: archives.createdAt, categoryId: archives.categoryId })
        .from(archives);

      const incMap = new Map<string, number>();
      for (const r of allIncoming) {
        const ym = r.receivedDate.slice(0, 7);
        incMap.set(ym, (incMap.get(ym) ?? 0) + 1);
      }
      const outMap = new Map<string, number>();
      for (const r of allOutgoing) {
        const ym = r.letterDate.slice(0, 7);
        outMap.set(ym, (outMap.get(ym) ?? 0) + 1);
      }
      const arcMap = new Map<string, number>();
      const arcCatCount = new Map<number, number>();
      for (const r of allArchives) {
        const ym = r.createdAt.slice(0, 7);
        arcMap.set(ym, (arcMap.get(ym) ?? 0) + 1);
        if (r.categoryId) {
          arcCatCount.set(r.categoryId, (arcCatCount.get(r.categoryId) ?? 0) + 1);
        }
      }

      // Attendance distribution & per-class breakdown this month
      const allClasses = await db
        .select({
          id: classes.id,
          name: classes.name,
          gradeLevel: classes.gradeLevel,
          isActiveAy: academicYears.isActive,
        })
        .from(classes)
        .innerJoin(academicYears, eq(academicYears.id, classes.academicYearId));

      const activeClasses = allClasses
        .filter((c) => c.isActiveAy === 1 && (!scope.restricted || scope.allowedClassIds.includes(c.id)))
        .sort((a, b) => a.gradeLevel - b.gradeLevel || a.name.localeCompare(b.name));

      const isWeekendToday = isWeekendISO(todayISO);
      const unfilledClassesToday = isWeekendToday
        ? []
        : activeClasses
            .filter((c) => !filledClassIdsToday.has(c.id) && !findHolidayForDate(todayISO, c.id, holidayRules))
            .map((c) => ({ id: c.id, name: c.name }));

      const allSessions = await db
        .select({
          id: attendanceSessions.id,
          classId: attendanceSessions.classId,
          sessionDate: attendanceSessions.sessionDate,
          isHoliday: attendanceSessions.isHoliday,
        })
        .from(attendanceSessions)
        .where(gte(attendanceSessions.sessionDate, `${year}-01-01`));

      const monthSessions = allSessions.filter(
        (s) => s.isHoliday === 0 && s.sessionDate.startsWith(currentYM),
      );
      const monthSessionClassMap = new Map(monthSessions.map((s) => [s.id, s.classId]));

      const attMonthMap = new Map<string, number>();
      const classStatsMap = new Map<number, { hadir: number; sakit: number; izin: number; alpha: number }>();
      for (const c of activeClasses) {
        classStatsMap.set(c.id, { hadir: 0, sakit: 0, izin: 0, alpha: 0 });
      }

      if (monthSessions.length > 0) {
        const allAttRecs = await db
          .select({ sessionId: attendanceRecords.sessionId, status: attendanceRecords.status })
          .from(attendanceRecords)
          .where(inArray(attendanceRecords.sessionId, monthSessions.map((s) => s.id)));

        for (const r of allAttRecs) {
          const clsId = monthSessionClassMap.get(r.sessionId);
          if (!clsId) continue;
          attMonthMap.set(r.status, (attMonthMap.get(r.status) ?? 0) + 1);
          const stat = classStatsMap.get(clsId);
          if (stat) {
            if (r.status === 'H') stat.hadir++;
            else if (r.status === 'S') stat.sakit++;
            else if (r.status === 'I') stat.izin++;
            else if (r.status === 'A') stat.alpha++;
          }
        }
      }

      const attByClass = activeClasses.map((c) => {
        const st = classStatsMap.get(c.id)!;
        return {
          class_name: c.name,
          hadir: st.hadir,
          sakit: st.sakit,
          izin: st.izin,
          alpha: st.alpha,
        };
      });

      const cats = await db.select().from(archiveCategories);
      const archivesByCategory = cats
        .map((c) => ({ category: c.name, count: arcCatCount.get(c.id) ?? 0 }))
        .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))
        .slice(0, 8);

      const recentActivities = await db
        .select({
          id: activityLogs.id,
          user_name: activityLogs.userName,
          role_name: activityLogs.roleName,
          action: activityLogs.action,
          module: activityLogs.module,
          details: activityLogs.details,
          created_at: activityLogs.createdAt,
        })
        .from(activityLogs)
        .orderBy(desc(activityLogs.id))
        .limit(10);

      return {
        todayISO,
        isWeekendToday,
        todayHoliday: todayHoliday ? { title: todayHoliday.title, holiday_type: todayHoliday.holidayType } : null,
        stats: {
          totalArchives,
          totalIncoming,
          totalOutgoing,
          outgoingDraftCount,
          outgoingFinalCount,
          totalStudents,
          totalTeachersStaff,
          totalClasses: activeClasses.length,
          totalUsers,
          unfilledClassesCount: unfilledClassesToday.length,
          todayHadir: attTodayMap.get('H') ?? 0,
          todaySakit: attTodayMap.get('S') ?? 0,
          todayIzin: attTodayMap.get('I') ?? 0,
          todayAlpha: attTodayMap.get('A') ?? 0,
        },
        unfilledClassesToday,
        upcomingHolidays,
        charts: {
          lettersMonthly: {
            labels: monthLabels.map((m) => m.label),
            incoming: monthLabels.map((m) => incMap.get(m.ym) ?? 0),
            outgoing: monthLabels.map((m) => outMap.get(m.ym) ?? 0),
          },
          archivesActivity: {
            labels: monthLabels.map((m) => m.label),
            uploads: monthLabels.map((m) => arcMap.get(m.ym) ?? 0),
            byCategory: archivesByCategory,
          },
          attendanceStatusMonth: {
            hadir: attMonthMap.get('H') ?? 0,
            sakit: attMonthMap.get('S') ?? 0,
            izin: attMonthMap.get('I') ?? 0,
            alpha: attMonthMap.get('A') ?? 0,
          },
          attendanceByClass: attByClass,
        },
        recentActivities,
      };
    }, 'Gagal memuat data dashboard.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
