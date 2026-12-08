import React, { useCallback, useEffect, useState } from 'react';
import { CalendarOff, CheckCheck, Download, Printer, Save } from 'lucide-react';
import { apiFetch, downloadFileAuthenticated, formatDateId } from '../api/client';
import type { AcademicYear, AuthUser, SchoolClass, SchoolSettings, SubjectItem, TeacherStaff } from '../types';

type AttStatus = 'H' | 'S' | 'I' | 'A';

interface SubjectStudentRow {
  student_id: number;
  nis: string;
  full_name: string;
  gender: 'L' | 'P';
  status: AttStatus;
  notes: string;
}

interface RecapResponse {
  totalMeetings: number;
  sessions: Array<{
    id: number;
    session_date: string;
    teaching_hour: string;
    topic: string | null;
    teacher_name: string | null;
  }>;
  classInfo: { id: number; name: string } | null;
  subjectInfo: { id: number; code: string; name: string } | null;
  academicYearName: string;
  semester: string;
  teacherName: string | null;
  rows: Array<{
    student_id: number;
    nis: string;
    full_name: string;
    hadir: number;
    sakit: number;
    izin: number;
    alpha: number;
    attendanceRate: number;
    sessionStatuses: Record<number, string>;
  }>;
}

interface AttendanceSubjectViewProps {
  user: AuthUser;
  settings: SchoolSettings;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}

const MONTHS = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

export const AttendanceSubjectView: React.FC<AttendanceSubjectViewProps> = ({ user, notify }) => {
  const canManage = user.roleCode === 'admin' || user.permissions.includes('attendance.manage');
  const now = new Date();
  const todayISO = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const [tab, setTab] = useState<'input' | 'recap'>('input');

  const [academicYears, setAcademicYears] = useState<AcademicYear[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [teachers, setTeachers] = useState<TeacherStaff[]>([]);

  const [ayId, setAyId] = useState('');
  const [semester, setSemester] = useState<'Ganjil' | 'Genap'>('Ganjil');
  const [subjectId, setSubjectId] = useState('');
  const [classId, setClassId] = useState('');
  const [sessionDate, setSessionDate] = useState(todayISO);
  const [teachingHour, setTeachingHour] = useState('JP 1-2');
  const [teacherId, setTeacherId] = useState('');
  const [topic, setTopic] = useState('');
  const [notes, setNotes] = useState('');

  const [holidayInfo, setHolidayInfo] = useState<{ title: string; holiday_type: string } | null>(null);
  const [isSavedSession, setIsSavedSession] = useState(false);
  const [students, setStudents] = useState<SubjectStudentRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Recap filter
  const [recapMonth, setRecapMonth] = useState(now.getMonth() + 1);
  const [recapYear, setRecapYear] = useState(now.getFullYear());
  const [recapData, setRecapData] = useState<RecapResponse | null>(null);

  useEffect(() => {
    apiFetch<{
      academic_years: AcademicYear[];
      classes: SchoolClass[];
      subjects: SubjectItem[];
      teachers: TeacherStaff[];
    }>('/api/subject-attendance/options')
      .then((res) => {
        setAcademicYears(res.academic_years);
        setClasses(res.classes);
        setSubjects(res.subjects);
        setTeachers(res.teachers);

        const activeAy = res.academic_years.find((a) => a.is_active === 1) ?? res.academic_years[0];
        if (activeAy) {
          setAyId(String(activeAy.id));
          setSemester(activeAy.active_semester);
        }
        if (res.subjects[0]) setSubjectId(String(res.subjects[0].id));
        const firstCls = activeAy ? res.classes.find((c) => c.academic_year_id === activeAy.id) ?? res.classes[0] : res.classes[0];
        if (firstCls) setClassId(String(firstCls.id));
        if (user.teacherStaffId) setTeacherId(String(user.teacherStaffId));
      })
      .catch((err) => notify('error', (err as Error).message));
  }, [notify, user.teacherStaffId]);

  const loadSession = useCallback(async () => {
    if (!subjectId || !classId || !ayId || !sessionDate) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        subject_id: subjectId,
        class_id: classId,
        academic_year_id: ayId,
        semester,
        date: sessionDate,
        teaching_hour: teachingHour,
      });
      const res = await apiFetch<{
        holiday: { title: string; holiday_type: string } | null;
        session: { teacher_id: number | null; topic: string | null; notes: string | null } | null;
        is_saved: boolean;
        students: SubjectStudentRow[];
      }>(`/api/subject-attendance/session?${qs.toString()}`);

      setHolidayInfo(res.holiday);
      setIsSavedSession(res.is_saved);
      setStudents(res.students);
      if (res.session) {
        if (res.session.teacher_id) setTeacherId(String(res.session.teacher_id));
        setTopic(res.session.topic || '');
        setNotes(res.session.notes || '');
      }
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [subjectId, classId, ayId, semester, sessionDate, teachingHour, notify]);

  const loadRecap = useCallback(async () => {
    if (!subjectId || !classId || !ayId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        subject_id: subjectId,
        class_id: classId,
        academic_year_id: ayId,
        semester,
        year: String(recapYear),
        month: String(recapMonth),
      });
      const res = await apiFetch<RecapResponse>(`/api/subject-attendance/recap?${qs.toString()}`);
      setRecapData(res);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [subjectId, classId, ayId, semester, recapYear, recapMonth, notify]);

  useEffect(() => {
    if (tab === 'input') loadSession();
    else loadRecap();
  }, [tab, loadSession, loadRecap]);

  const setAllPresent = () => {
    setStudents((prev) => prev.map((s) => ({ ...s, status: 'H' })));
  };

  const handleSaveSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subjectId || !classId || !ayId) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/subject-attendance/session', {
        method: 'POST',
        body: JSON.stringify({
          subject_id: Number(subjectId),
          class_id: Number(classId),
          academic_year_id: Number(ayId),
          semester,
          session_date: sessionDate,
          teaching_hour: teachingHour,
          teacher_id: teacherId ? Number(teacherId) : null,
          topic: topic.trim() || null,
          notes: notes.trim() || null,
          records: students.map((s) => ({ student_id: s.student_id, status: s.status, notes: s.notes || null })),
        }),
      });
      notify('success', res.message);
      setIsSavedSession(true);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const exportFile = (format: 'pdf' | 'excel') => {
    const qs = new URLSearchParams({
      subject_id: subjectId,
      class_id: classId,
      academic_year_id: ayId,
      semester,
      year: String(recapYear),
      month: String(recapMonth),
    });
    const url =
      format === 'pdf'
        ? `/api/subject-attendance/export-pdf?${qs.toString()}`
        : `/api/subject-attendance/export-excel?${qs.toString()}`;
    const ext = format === 'pdf' ? 'pdf' : 'xlsx';
    downloadFileAuthenticated(url, `Absensi_Mapel_${recapYear}_${recapMonth}.${ext}`).catch((e) =>
      notify('error', (e as Error).message),
    );
  };

  const activeClasses = classes.filter((c) => !ayId || String(c.academic_year_id) === ayId);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Absensi Guru Mata Pelajaran</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Pencatatan kehadiran siswa per jam pelajaran &amp; materi pembelajaran, terpisah dari absensi wali kelas namun memakai data siswa yang sama.
          </p>
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setTab('input')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              tab === 'input' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Input Pertemuan Mapel
          </button>
          <button
            type="button"
            onClick={() => setTab('recap')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              tab === 'recap' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Rekap Pertemuan &amp; Cetak F4
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Tahun Ajaran</label>
          <select value={ayId} onChange={(e) => setAyId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            {academicYears.map((ay) => (
              <option key={ay.id} value={ay.id}>TA {ay.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Semester</label>
          <select value={semester} onChange={(e) => setSemester(e.target.value as 'Ganjil' | 'Genap')} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="Ganjil">Ganjil</option>
            <option value="Genap">Genap</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Mata Pelajaran</label>
          <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>[{s.code}] {s.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Kelas</label>
          <select value={classId} onChange={(e) => setClassId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            {activeClasses.map((c) => (
              <option key={c.id} value={c.id}>Kelas {c.name}</option>
            ))}
          </select>
        </div>

        {tab === 'input' ? (
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Tanggal Pertemuan</label>
            <input type="date" value={sessionDate} onChange={(e) => setSessionDate(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Bulan</label>
              <select value={recapMonth} onChange={(e) => setRecapMonth(Number(e.target.value))} className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>{m}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Tahun</label>
              <input type="number" min={2020} max={2040} value={recapYear} onChange={(e) => setRecapYear(Number(e.target.value))} className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg font-mono" />
            </div>
          </div>
        )}
      </div>

      {tab === 'input' ? (
        <form onSubmit={handleSaveSession} className="space-y-4">
          {holidayInfo && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-center gap-3 text-sm text-amber-900">
              <CalendarOff className="w-5 h-5 shrink-0 text-amber-700" />
              <div>
                <strong>Hari Libur Kalender Sekolah:</strong> {holidayInfo.title} ({holidayInfo.holiday_type}). Pastikan pengisian sesi sesuai kegiatan kelas.
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Jam Pelajaran (JP)</label>
              <input
                type="text"
                value={teachingHour}
                onChange={(e) => setTeachingHour(e.target.value)}
                placeholder="JP 1-2"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Guru Mata Pelajaran</label>
              <select value={teacherId} onChange={(e) => setTeacherId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                <option value="">-- Pilih Guru --</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>{t.full_name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Materi / Topik Pembelajaran</label>
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="mis. Senam Lantai / Pecahan"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Catatan Sesi</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Opsional"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
              <div className="text-xs font-semibold text-slate-700">
                {isSavedSession ? 'Sesi tersimpan di database (dapat diperbarui)' : 'Sesi baru belum disimpan'} · {students.length} siswa
              </div>
              {canManage && students.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={setAllPresent}
                    className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    Semua Hadir (H)
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-1.5 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {saving ? 'Menyimpan...' : 'Simpan Absensi Mapel'}
                  </button>
                </div>
              )}
            </div>

            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500">Memuat daftar siswa...</div>
            ) : students.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">Belum ada siswa aktif pada kelas ini.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-4 w-12 text-center">No</th>
                      <th className="py-2.5 px-4 w-28">NIS</th>
                      <th className="py-2.5 px-4">Nama Siswa</th>
                      <th className="py-2.5 px-4 text-center">Status Kehadiran</th>
                      <th className="py-2.5 px-4">Catatan Siswa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {students.map((stu, idx) => (
                      <tr key={stu.student_id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-4 text-center font-mono text-xs text-slate-500">{idx + 1}</td>
                        <td className="py-2 px-4 font-mono text-xs text-slate-700">{stu.nis}</td>
                        <td className="py-2 px-4 font-medium text-slate-900">{stu.full_name}</td>
                        <td className="py-2 px-4">
                          <div className="flex items-center justify-center gap-1">
                            {(['H', 'S', 'I', 'A'] as AttStatus[]).map((st) => (
                              <button
                                key={st}
                                type="button"
                                disabled={!canManage}
                                onClick={() =>
                                  setStudents((prev) =>
                                    prev.map((row) => (row.student_id === stu.student_id ? { ...row, status: st } : row)),
                                  )
                                }
                                className={`w-8 h-7 text-xs font-mono font-bold rounded border cursor-pointer ${
                                  stu.status === st
                                    ? st === 'H'
                                      ? 'bg-emerald-600 text-white border-emerald-600'
                                      : st === 'S'
                                        ? 'bg-amber-600 text-white border-amber-600'
                                        : st === 'I'
                                          ? 'bg-sky-600 text-white border-sky-600'
                                          : 'bg-red-600 text-white border-red-600'
                                    : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                {st}
                              </button>
                            ))}
                          </div>
                        </td>
                        <td className="py-2 px-4">
                          <input
                            type="text"
                            disabled={!canManage}
                            value={stu.notes || ''}
                            onChange={(e) =>
                              setStudents((prev) =>
                                prev.map((row) =>
                                  row.student_id === stu.student_id ? { ...row, notes: e.target.value } : row,
                                ),
                              )
                            }
                            placeholder="Opsional"
                            className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600">
              Total Pertemuan Tercatat: <strong className="font-mono text-slate-900">{recapData?.totalMeetings ?? 0}</strong> ·{' '}
              {recapData?.subjectInfo ? `${recapData.subjectInfo.name} · Kelas ${recapData.classInfo?.name}` : ''}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => exportFile('pdf')}
                className="px-3 py-1.5 text-xs font-semibold bg-[#0B4EA2] text-white rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                PDF F4 Landscape
              </button>
              <button
                type="button"
                onClick={() => exportFile('excel')}
                className="px-3 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-emerald-700" />
                Excel F4 Landscape
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500">Menghitung rekap pertemuan mapel...</div>
            ) : !recapData || recapData.rows.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">Belum ada data siswa atau pertemuan di bulan ini.</div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 font-bold text-slate-700">
                    <th className="py-2.5 px-3 text-center w-10">No</th>
                    <th className="py-2.5 px-3">NIS</th>
                    <th className="py-2.5 px-3 min-w-[160px]">Nama Siswa</th>
                    {recapData.sessions.map((ses, i) => (
                      <th key={ses.id} className="py-2.5 px-2 text-center font-mono whitespace-nowrap" title={`${ses.session_date} (${ses.teaching_hour}) ${ses.topic || ''}`}>
                        P{i + 1}
                        <div className="text-[10px] font-normal text-slate-500">{formatDateId(ses.session_date).slice(0, 6)}</div>
                      </th>
                    ))}
                    <th className="py-2.5 px-2 text-center bg-emerald-50 text-emerald-800">H</th>
                    <th className="py-2.5 px-2 text-center bg-amber-50 text-amber-800">S</th>
                    <th className="py-2.5 px-2 text-center bg-sky-50 text-sky-800">I</th>
                    <th className="py-2.5 px-2 text-center bg-red-50 text-red-800">A</th>
                    <th className="py-2.5 px-3 text-right">% Hadir</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recapData.rows.map((r, idx) => (
                    <tr key={r.student_id} className="hover:bg-slate-50/70">
                      <td className="py-2 px-3 text-center font-mono text-slate-500">{idx + 1}</td>
                      <td className="py-2 px-3 font-mono text-slate-700">{r.nis}</td>
                      <td className="py-2 px-3 font-medium text-slate-900">{r.full_name}</td>
                      {recapData.sessions.map((ses) => (
                        <td key={ses.id} className="py-2 px-2 text-center font-mono font-semibold">
                          {r.sessionStatuses[ses.id] || '-'}
                        </td>
                      ))}
                      <td className="py-2 px-2 text-center font-mono font-bold text-emerald-700">{r.hadir}</td>
                      <td className="py-2 px-2 text-center font-mono font-bold text-amber-700">{r.sakit}</td>
                      <td className="py-2 px-2 text-center font-mono font-bold text-sky-700">{r.izin}</td>
                      <td className="py-2 px-2 text-center font-mono font-bold text-red-700">{r.alpha}</td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">{r.attendanceRate}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
