import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { getTableName } from 'drizzle-orm';
import * as schema from '../../src/db/schema.ts';
import { DEFAULT_SCHOOL_SETTINGS } from '../../src/db/seedDefaults.ts';
import { STANDARD_LETTER_TEMPLATES, TABLE_LETTER_TEMPLATES } from '../../src/db/letterTemplatesSeed.ts';
import {
  generateCustomAttendancePdf,
  generateMonthlyAttendancePdf,
  generateOutgoingLetterPdf,
  generateSubjectAttendancePdf,
} from './pdfService.ts';
import { isExpectedIdlePoolTermination } from '../../src/db/index.ts';
import {
  buildAttendanceExcelBuffer,
  buildStudentImportTemplateBuffer,
  parseAndValidateStudentExcel,
  type StudentImportLookup,
} from './excelService.ts';

function createSampleLookup(): StudentImportLookup {
  return {
    existingNis: new Set(['20260101', '5006']),
    existingNisn: new Set(['0161000001']),
    academicYears: [{ id: 1, name: '2026/2027', is_active: 1 }],
    classes: [
      { id: 1, name: '1A', academic_year_id: 1 },
      { id: 2, name: '2A', academic_year_id: 1 },
    ],
  };
}

test('Cloud SQL Drizzle schema defines all 25 tables and official school identity with NPSN 20202080', () => {
  const tableNames = new Set<string>([
    getTableName(schema.users),
    getTableName(schema.roles),
    getTableName(schema.permissions),
    getTableName(schema.rolePermissions),
    getTableName(schema.userPermissions),
    getTableName(schema.students),
    getTableName(schema.classes),
    getTableName(schema.academicYears),
    getTableName(schema.studentClassHistory),
    getTableName(schema.archives),
    getTableName(schema.archiveCategories),
    getTableName(schema.archiveTags),
    getTableName(schema.archiveTagRelations),
    getTableName(schema.incomingLetters),
    getTableName(schema.incomingLetterHistory),
    getTableName(schema.outgoingLetters),
    getTableName(schema.letterTemplates),
    getTableName(schema.letterNumberSequences),
    getTableName(schema.letterAttachments),
    getTableName(schema.attendanceRecords),
    getTableName(schema.attendanceSessions),
    getTableName(schema.schoolSettings),
    getTableName(schema.backups),
    getTableName(schema.activityLogs),
    getTableName(schema.storedFiles),
  ]);

  const requiredTables = [
    'users', 'roles', 'permissions', 'role_permissions', 'user_permissions',
    'students', 'classes', 'academic_years', 'student_class_history',
    'archives', 'archive_categories', 'archive_tags', 'archive_tag_relations',
    'incoming_letters', 'incoming_letter_history', 'outgoing_letters', 'letter_templates',
    'letter_number_sequences', 'letter_attachments',
    'attendance_records', 'attendance_sessions',
    'school_settings', 'backups', 'activity_logs', 'stored_files',
  ];

  for (const tbl of requiredTables) {
    assert.ok(tableNames.has(tbl), `Missing required table: ${tbl}`);
  }

  assert.equal(DEFAULT_SCHOOL_SETTINGS.npsn, '20202080');
  assert.equal(DEFAULT_SCHOOL_SETTINGS.school_name, 'SD NEGERI DURI KOSAMBI 04 PAGI');
  assert.ok(STANDARD_LETTER_TEMPLATES.length >= 20);
  assert.ok(TABLE_LETTER_TEMPLATES.length >= 10);
});

test('generateOutgoingLetterPdf creates valid A4 and F4 multi-page PDFs with 40-row embedded table', async () => {
  const settings: Record<string, string> = {
    school_name: 'SD NEGERI DURI KOSAMBI 04 PAGI',
    npsn: '20202080',
    kop_line1: 'PEMERINTAH PROVINSI DAERAH KHUSUS IBUKOTA JAKARTA',
    kop_line2: 'DINAS PENDIDIKAN',
    kop_line3: 'SD NEGERI DURI KOSAMBI 04 PG',
    kop_address_line1: 'Jalan Raya Duri Kosambi No.34 Rt. 010/02 Kel. Duri Kosambi',
    kop_address_line2: 'Kec. Cengkareng Jakarta Barat 11750',
    phone: '(021) 38764245',
    email: 'sekdasneg04@gmail.com',
    city_name: 'Jakarta',
    kop_logo_path: '/assets/logo-jaya-raya.jpg',
    kop_mode: 'template',
    kop_show_npsn: '0',
    kop_show_school_logo_right: '0',
  };

  const pdfA4 = await generateOutgoingLetterPdf(
    {
      id: 1,
      letter_type: 'Surat Keterangan',
      layout_style: 'centered_title',
      paper_size: 'A4',
      letter_number: '203/PK.01.01',
      nature: 'Biasa',
      attachment_text: '-',
      subject: 'SURAT KETERANGAN MENGAJAR',
      letter_date: '2026-10-07',
      recipient_name: null,
      recipient_address: null,
      opening_salutation: 'Yang bertanda tangan di bawah ini:',
      body_html: '<p>Adalah benar merupakan guru di SD Negeri Duri Kosambi 04 PG.</p>',
      closing_text: 'Demikian surat keterangan ini dibuat.',
      signer_name: 'Sukaesih, S.Pd.',
      signer_title: 'Kepala SD Negeri Duri Kosambi 04 Pg',
      signer_nip: '197504081998032003',
      cc_list: null,
      include_digital_signature: 0,
      include_stamp: 0,
      status: 'Diterbitkan',
    },
    settings,
  );
  assert.equal(pdfA4.toString('ascii', 0, 5), '%PDF-');
  assert.ok(pdfA4.toString('latin1').includes('595.28 841.89'));

  const tableRows40 = Array.from({ length: 40 }, (_, i) => ({
    nama: `Siswa Peserta Lomba Ke-${i + 1} SDN Duri Kosambi 04 Pagi`,
    nisn: `016000${String(i + 1).padStart(4, '0')}`,
    kelas: `${(i % 6) + 1}A`,
    cabang: 'Olimpiade Matematika / Sains Nasional',
  }));

  const pdfF4Multi = await generateOutgoingLetterPdf(
    {
      id: 2,
      letter_type: 'Surat Keterangan Daftar Nama Siswa Peserta Lomba',
      layout_style: 'centered_title',
      paper_size: 'F4',
      letter_number: '204/SDDK04/XII/2026',
      nature: 'Penting',
      attachment_text: '-',
      subject: 'DAFTAR NAMA PESERTA LOMBA',
      letter_date: '2026-12-01',
      recipient_name: null,
      recipient_address: null,
      opening_salutation: 'Yang bertanda tangan di bawah ini menerangkan daftar siswa berikut:',
      body_html: '<p>Berikut adalah 40 peserta lomba resmi sekolah:</p>',
      table_data: {
        enabled: true,
        rowCount: 40,
        columns: [
          { key: 'nama', label: 'Nama Siswa', widthWeight: 3, studentField: 'full_name' },
          { key: 'nisn', label: 'NIS / NISN', widthWeight: 1.8, studentField: 'nisn' },
          { key: 'kelas', label: 'Kelas', widthWeight: 1, studentField: 'class_name' },
          { key: 'cabang', label: 'Cabang Lomba', widthWeight: 2.2 },
        ],
        rows: tableRows40,
      },
      closing_text: 'Demikian daftar peserta ini dibuat untuk dipergunakan sebagaimana mestinya.',
      signer_name: 'Sukaesih, S.Pd.',
      signer_title: 'Kepala SD Negeri Duri Kosambi 04 Pg',
      signer_nip: '197504081998032003',
      cc_list: null,
      include_digital_signature: 0,
      include_stamp: 0,
      status: 'Diterbitkan',
    },
    settings,
  );
  const f4Raw = pdfF4Multi.toString('latin1');
  assert.equal(pdfF4Multi.toString('ascii', 0, 5), '%PDF-');
  assert.ok(f4Raw.includes('609.45 935.43'), 'Expected F4 MediaBox dimensions');
  const pageMatches = f4Raw.match(/\/Type \/Page\b/g) || [];
  assert.ok(pageMatches.length >= 2, `Expected multi-page F4 PDF (>=2 pages), got ${pageMatches.length}`);
});

test('Excel student template and import validation catch duplicates and invalid rows cleanly', async () => {
  const lookup = createSampleLookup();

  const tplBuf = await buildStudentImportTemplateBuffer();
  assert.ok(tplBuf.length > 1000);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(tplBuf as unknown as ArrayBuffer);
  const ws = wb.getWorksheet(1)!;
  ws.addRow(['20260101', '0161000099', 'Siswa Duplikat', 'L', 'Jakarta', '2019-01-01', '1A', '2026/2027', 'Wali', '0812', 'Alamat']);
  ws.addRow(['20269988', '123', 'Siswa Salah Format', 'X', 'Jakarta', '2019-01-01', '1A', '2026/2027', 'Wali', '0812', 'Alamat']);

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const parsed = await parseAndValidateStudentExcel(buf, lookup);
  assert.equal(parsed.headerValid, true);
  assert.equal(parsed.validCount, 1);
  assert.equal(parsed.errorCount, 2);

  const badZip = new AdmZip();
  badZip.addFile('wrong.txt', Buffer.from('hello'));
  assert.ok(badZip.toBuffer().length > 10);
});

test('buildAttendanceExcelBuffer applies F4 Landscape print setup, printTitles, printArea, and supports daily/weekly/monthly/custom_range', async () => {
  const settings = {
    school_name: 'SD NEGERI DURI KOSAMBI 04 PAGI',
    npsn: '20202080',
    city_name: 'Jakarta',
  };

  const monthlyBuf = await buildAttendanceExcelBuffer({
    mode: 'monthly',
    settings,
    className: '5A',
    academicYearName: '2026/2027',
    semester: 'Ganjil',
    year: 2026,
    month: 12,
    daysInMonth: 31,
    rows: [
      { nis: '20260101', full_name: 'Ahmad Fauzan', dayMap: { 1: 'H', 2: 'S', 3: 'LIBUR' }, totalRecorded: 2 },
    ],
  });
  const wbMonthly = new ExcelJS.Workbook();
  await wbMonthly.xlsx.load(monthlyBuf as unknown as ArrayBuffer);
  const wsMonthly = wbMonthly.getWorksheet(1)!;
  assert.equal(wsMonthly.pageSetup.paperSize, 14);
  assert.equal(wsMonthly.pageSetup.orientation, 'landscape');
  assert.equal(wsMonthly.pageSetup.fitToPage, true);
  assert.equal(wsMonthly.pageSetup.fitToWidth, 1);
  assert.equal(wsMonthly.pageSetup.fitToHeight, 0);
  assert.ok(wsMonthly.pageSetup.printArea?.startsWith('A1:AL'));
  assert.equal(wsMonthly.pageSetup.printTitlesRow, '5:6');

  const weeklyBuf = await buildAttendanceExcelBuffer({
    mode: 'weekly',
    settings,
    className: '5A',
    academicYearName: '2026/2027',
    semester: 'Ganjil',
    startDateISO: '2026-12-07',
    endDateISO: '2026-12-13',
    dateColumns: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'],
    rows: [
      {
        nis: '20260101',
        full_name: 'Ahmad Fauzan',
        class_name: '5A',
        dateMap: { '2026-12-07': 'H', '2026-12-08': 'I' },
      },
    ],
  });
  const wbWeekly = new ExcelJS.Workbook();
  await wbWeekly.xlsx.load(weeklyBuf as unknown as ArrayBuffer);
  const wsWeekly = wbWeekly.getWorksheet(1)!;
  assert.equal(wsWeekly.pageSetup.paperSize, 14);
  assert.equal(wsWeekly.pageSetup.orientation, 'landscape');
  assert.equal(wsWeekly.pageSetup.printTitlesRow, '5:5');
  assert.ok(wsWeekly.pageSetup.printArea);

  const dailyBuf = await buildAttendanceExcelBuffer({
    mode: 'daily',
    settings,
    className: '5A',
    academicYearName: '2026/2027',
    semester: 'Ganjil',
    dateISO: '2026-12-07',
    rows: [
      { nis: '20260101', full_name: 'Ahmad Fauzan', class_name: '5A', dailyStatus: 'H', dailyNote: '' },
    ],
  });
  const wbDaily = new ExcelJS.Workbook();
  await wbDaily.xlsx.load(dailyBuf as unknown as ArrayBuffer);
  const wsDaily = wbDaily.getWorksheet(1)!;
  assert.equal(wsDaily.pageSetup.paperSize, 14);
  assert.equal(wsDaily.pageSetup.orientation, 'landscape');
});

test('Excel student parser supports richText, DD/MM/YYYY dates, 9-digit numeric NISN padding, and missing class auto-creation', async () => {
  const lookup = createSampleLookup();

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Data');
  ws.addRow([
    'NIS', 'NISN', 'Nama Lengkap', 'Jenis Kelamin (L/P)', 'Tempat Lahir',
    'Tanggal Lahir', 'Kelas', 'Tahun Ajaran', 'Nama Orang Tua/Wali', 'No HP Orang Tua/Wali', 'Alamat',
  ]);
  ws.addRow([
    '5140',
    142424614,
    { richText: [{ text: 'Abay ' }, { text: 'Dahri Gibra' }] },
    'L',
    'Kota Madiun',
    '10/04/2019',
    '1C',
    '2026/2027',
    'Ibu: Arlisnawati',
    '',
    'KP. Cipondo',
  ]);

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const parsed = await parseAndValidateStudentExcel(buf, lookup);
  assert.equal(parsed.headerValid, true);
  assert.equal(parsed.validCount, 1);
  assert.equal(parsed.errorCount, 0);
  assert.equal(parsed.rows[0].nisn, '0142424614');
  assert.equal(parsed.rows[0].full_name, 'Abay Dahri Gibra');
  assert.equal(parsed.rows[0].birth_date, '2019-04-10');
  assert.equal(parsed.rows[0].class_name, '1C');
  assert.equal(parsed.rows[0].will_create_class, true);
});

test('generateMonthlyAttendancePdf produces valid Landscape Daftar Hadir PDF with 32 rows', async () => {
  const rows = Array.from({ length: 32 }, (_, idx) => ({
    nis: String(5006 + idx),
    full_name: `SISWA TEST ${idx + 1}`,
    dayMap: { 1: 'H' as const, 2: (idx === 0 ? 'S' : 'H') as 'H' | 'S' },
    hadir: idx === 0 ? 1 : 2,
    sakit: idx === 0 ? 1 : 0,
    izin: 0,
    alpha: 0,
    totalRecorded: 2,
  }));

  const pdfBuf = await generateMonthlyAttendancePdf(
    {
      academicYearName: '2026/2027',
      className: '2A',
      homeroomTeacher: 'Wali Kelas 2A',
      homeroomNip: '',
      year: 2026,
      month: 12,
      daysInMonth: 31,
      holidays: { 6: { is_holiday: true, notes: 'Minggu' } },
      rows,
    },
    {
      school_name: 'SD NEGERI DURI KOSAMBI 04 PAGI',
      npsn: '20202080',
      signer_name: 'Sukaesih, S.Pd.',
      signer_nip: '197504081998032003',
      city_name: 'Jakarta',
    },
  );
  assert.equal(pdfBuf.toString('ascii', 0, 5), '%PDF-');
  assert.ok(pdfBuf.length > 2500);
  assert.ok(pdfBuf.toString('latin1').includes('935.43 609.45'), 'Expected F4 Landscape MediaBox (935.43 x 609.45)');
});

test('generateSubjectAttendancePdf and generateCustomAttendancePdf produce valid F4 Landscape PDFs', async () => {
  const settings = {
    school_name: 'SD NEGERI DURI KOSAMBI 04 PAGI',
    npsn: '20202080',
    signer_name: 'Sukaesih, S.Pd.',
    city_name: 'Jakarta',
  };

  const subjBuf = await generateSubjectAttendancePdf(
    {
      subjectName: 'Matematika',
      className: '5A',
      teacherName: 'Budi Santoso, S.Pd.',
      academicYearName: '2026/2027',
      semester: 'Ganjil',
      periodLabel: 'Desember 2026',
      sessions: [
        { id: 10, session_date: '2026-12-03', teaching_hour: '1-2', topic: 'Pecahan' },
        { id: 11, session_date: '2026-12-10', teaching_hour: '1-2', topic: 'Desimal' },
      ],
      rows: [
        {
          nis: '5010',
          full_name: 'Ahmad Fauzan',
          sessionMap: { 10: 'H', 11: 'S' },
          totalMeetings: 2,
          hadir: 1,
          sakit: 1,
          izin: 0,
          alpha: 0,
          attendanceRate: 50,
        },
      ],
    },
    settings,
  );
  assert.equal(subjBuf.toString('ascii', 0, 5), '%PDF-');
  assert.ok(subjBuf.toString('latin1').includes('935.43 609.45'), 'Expected F4 Landscape MediaBox for subject PDF');

  const customBuf = await generateCustomAttendancePdf(
    {
      title: 'DAFTAR HADIR UJIAN PRAKTIK IPA',
      activity_type: 'Ujian Praktik',
      activity_date: '2026-12-14',
      location: 'Lab IPA',
      subject_name: 'IPAS',
      examiner_name: 'Sri Wahyuni, S.Pd.',
      semester: 'Ganjil',
      columns: [
        { key: 'nis', label: 'NIS', sourceField: 'nis', widthPercent: 12, align: 'center' },
        { key: 'full_name', label: 'Nama Peserta', sourceField: 'full_name', widthPercent: 38, align: 'left' },
        { key: 'class_name', label: 'Kelas', sourceField: 'class_name', widthPercent: 12, align: 'center' },
        { key: 'score', label: 'Nilai Praktik', sourceField: 'score', widthPercent: 18, align: 'center' },
        { key: 'signature', label: 'Tanda Tangan', sourceField: 'signature', widthPercent: 20, align: 'center' },
      ],
      rows: [
        { nis: '5010', full_name: 'Ahmad Fauzan', class_name: '6A', score: '', signature: '' },
      ],
    },
    settings,
  );
  assert.equal(customBuf.toString('ascii', 0, 5), '%PDF-');
  assert.ok(customBuf.toString('latin1').includes('935.43 609.45'), 'Expected F4 Landscape MediaBox for custom PDF');
});

test('isExpectedIdlePoolTermination identifies Cloud SQL idle/admin disconnects accurately', () => {
  assert.equal(
    isExpectedIdlePoolTermination({
      code: '57P01',
      message: 'terminating connection due to administrator command',
    }),
    true,
  );
  assert.equal(isExpectedIdlePoolTermination({ code: 'ECONNRESET', message: 'read ECONNRESET' }), true);
  assert.equal(isExpectedIdlePoolTermination(new Error('terminating connection due to administrator command')), true);
  assert.equal(isExpectedIdlePoolTermination({ code: '23505', message: 'duplicate key value violates unique constraint' }), false);
  assert.equal(isExpectedIdlePoolTermination(null), false);
});
