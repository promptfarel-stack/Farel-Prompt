import { count, eq, inArray } from 'drizzle-orm';
import { db, safeDbQuery } from './index.ts';
import {
  academicYears,
  archiveCategories,
  attendancePrintSettings,
  classes,
  customAttendanceTemplates,
  letterheads,
  letterTemplates,
  permissions,
  rolePermissions,
  roles,
  schoolSettings,
  subjects,
} from './schema.ts';
import { getJakartaNowISO } from '../../server/utils/domain.ts';
import { ALL_NEW_LETTER_TEMPLATES, OLD_DEACTIVATED_TEMPLATE_CODES } from './letterTemplatesSeed.ts';

let seededOnceInProcess = false;

export const DEFAULT_SCHOOL_SETTINGS: Record<string, string> = {
  school_name: 'SD NEGERI DURI KOSAMBI 04 PAGI',
  npsn: '20202080',
  jenjang: 'SD',
  status_sekolah: 'Negeri',
  kop_line1: 'PEMERINTAH PROVINSI DAERAH KHUSUS IBUKOTA JAKARTA',
  kop_line2: 'DINAS PENDIDIKAN',
  kop_line3: 'SD NEGERI DURI KOSAMBI 04 PG',
  kop_address_line1: 'Jalan Raya Duri Kosambi No.34 Rt. 010/02 Kel. Duri Kosambi',
  kop_address_line2: 'Kec. Cengkareng Jakarta Barat 11750',
  address: 'Jalan Raya Duri Kosambi No.34 Rt. 010/02 Kel. Duri Kosambi, Kec. Cengkareng, Jakarta Barat 11750',
  phone: '(021) 38764245',
  email: 'sekdasneg04@gmail.com',
  city_name: 'Jakarta',
  logo_path: '/assets/aistudio/WhatsApp_Image_2026-12-05_at_22.37.02__9__1d9cb566.jpeg',
  kop_logo_path: '/assets/logo-jaya-raya.jpg',
  kop_custom_image_path: '',
  kop_mode: 'template',
  kop_show_npsn: '0',
  kop_show_school_logo_right: '0',
  signature_image_path: '',
  stamp_image_path: '',
  signer_name: 'Sukaesih, S.Pd.',
  signer_nip: '197504081998032003',
  signer_nrk: '124940',
  signer_title: 'Kepala SD Negeri Duri Kosambi 04 Pg',
  letter_number_pattern: '[NOMOR]/[KODE]/[BULAN]/[TAHUN]',
  letter_default_code: 'SDDK04',
  letter_reset_period: 'yearly',
  timezone: 'Asia/Jakarta',
  date_format: 'DD MMMM YYYY',
  google_login_enabled: '1',
  google_allowed_domains: '',
  google_allowed_emails: '',
};

export async function ensureBaseSeeded(): Promise<void> {
  if (seededOnceInProcess) return;
  await safeDbQuery(async () => {
    const now = getJakartaNowISO();

    // 1. Ensure Roles exist (including kepala_sekolah & guru_mapel)
    const defaultRoles = [
      {
        code: 'admin',
        name: 'Administrator',
        description: 'Akses penuh seluruh sistem, pengguna, backup, audit, dan pengaturan sekolah.',
      },
      {
        code: 'kepala_sekolah',
        name: 'Kepala Sekolah',
        description: 'Melihat seluruh data sekolah, laporan absensi, menyetujui/menandatangani surat resmi, dan riwayat aktivitas.',
      },
      {
        code: 'guru',
        name: 'Guru Kelas / Wali Kelas',
        description: 'Mengelola absensi harian kelas yang ditugaskan, laporan kehadiran, data siswa, serta akses arsip yang diizinkan.',
      },
      {
        code: 'guru_mapel',
        name: 'Guru Mata Pelajaran',
        description: 'Mengelola absensi per mata pelajaran (seperti PAI, PJOK, dll.) pada kelas-kelas yang ditugaskan.',
      },
      {
        code: 'staf',
        name: 'Staf Administrasi / TU',
        description: 'Mengelola arsip digital, surat masuk, pembuatan surat keluar, data master siswa/guru, dan daftar hadir khusus.',
      },
    ];
    for (const r of defaultRoles) {
      await db
        .insert(roles)
        .values({ ...r, createdAt: now, updatedAt: now })
        .onConflictDoNothing();
    }

    // 2. Ensure Permissions exist (upsert new granular permissions cleanly without wiping existing role customization)
    const permsData = [
      { code: 'dashboard.view', name: 'Lihat Dashboard', module: 'Dashboard', description: 'Melihat ringkasan statistik dan grafik sekolah' },
      { code: 'archives.view', name: 'Lihat Arsip', module: 'Manajemen Arsip', description: 'Melihat dan mengunduh arsip' },
      { code: 'archives.manage', name: 'Kelola Arsip', module: 'Manajemen Arsip', description: 'Mengunggah dan mengubah arsip' },
      { code: 'archives.delete', name: 'Hapus Arsip', module: 'Manajemen Arsip', description: 'Menghapus arsip dokumen' },
      { code: 'incoming.view', name: 'Lihat Surat Masuk', module: 'Surat Masuk', description: 'Melihat daftar dan lampiran surat masuk' },
      { code: 'incoming.manage', name: 'Kelola Surat Masuk', module: 'Surat Masuk', description: 'Mencatat dan memperbarui surat masuk' },
      { code: 'incoming.delete', name: 'Hapus Surat Masuk', module: 'Surat Masuk', description: 'Menghapus surat masuk' },
      { code: 'outgoing.view', name: 'Lihat Surat Keluar', module: 'Surat Keluar', description: 'Melihat dan mengunduh surat keluar PDF' },
      { code: 'outgoing.create', name: 'Buat Surat Keluar', module: 'Surat Keluar', description: 'Membuat draft dan mengajukan surat keluar' },
      { code: 'outgoing.approve', name: 'Setujui & Terbitkan Surat', module: 'Surat Keluar', description: 'Menyetujui dan menerbitkan surat resmi kepala sekolah' },
      { code: 'outgoing.delete', name: 'Hapus Surat Keluar', module: 'Surat Keluar', description: 'Menghapus draft surat keluar' },
      { code: 'letterheads.manage', name: 'Kelola Kop Surat', module: 'Surat Keluar', description: 'Mengatur desain Kop Surat 1, Kop Surat 2, logo, dan margin' },
      { code: 'students.view', name: 'Lihat Data Siswa', module: 'Data Siswa', description: 'Melihat daftar siswa dan kelas' },
      { code: 'students.manage', name: 'Kelola Data Siswa', module: 'Data Siswa', description: 'Menambah, mengubah, impor, dan ekspor siswa' },
      { code: 'students.delete', name: 'Hapus / Nonaktifkan Siswa', module: 'Data Siswa', description: 'Menonaktifkan atau menghapus siswa' },
      { code: 'teachers.view', name: 'Lihat Data Guru & Mapel', module: 'Data Master', description: 'Melihat daftar guru, tendik, mapel, dan penugasan' },
      { code: 'teachers.manage', name: 'Kelola Data Guru & Mapel', module: 'Data Master', description: 'Mengelola data guru, tendik, wali kelas, mapel, dan penugasan' },
      { code: 'attendance.view', name: 'Lihat Absensi Harian', module: 'Absensi', description: 'Melihat rekap dan laporan absensi harian' },
      { code: 'attendance.manage', name: 'Input & Ubah Absensi Harian', module: 'Absensi', description: 'Mencatat dan mengubah absensi harian' },
      { code: 'attendance.subject.view', name: 'Lihat Absensi Mapel', module: 'Absensi', description: 'Melihat daftar hadir per mata pelajaran' },
      { code: 'attendance.subject.manage', name: 'Input Absensi Mapel', module: 'Absensi', description: 'Mencatat daftar hadir per mata pelajaran' },
      { code: 'attendance.custom.view', name: 'Lihat Daftar Hadir Khusus', module: 'Absensi', description: 'Melihat daftar hadir ujian, praktik, rapat, dan kegiatan' },
      { code: 'attendance.custom.manage', name: 'Kelola Daftar Hadir Khusus', module: 'Absensi', description: 'Membuat template dan mengelola daftar hadir khusus' },
      { code: 'holidays.view', name: 'Lihat Kalender Libur', module: 'Absensi', description: 'Melihat kalender libur dan kegiatan sekolah' },
      { code: 'holidays.manage', name: 'Kelola Kalender Libur', module: 'Absensi', description: 'Menambah dan mengubah jadwal libur sekolah' },
      { code: 'users.manage', name: 'Kelola Pengguna & Hak Akses', module: 'Pengguna', description: 'Membuat akun, reset password, dan atur izin' },
      { code: 'backups.manage', name: 'Kelola Backup & Restore', module: 'Backup', description: 'Membuat dan memulihkan cadangan database & berkas' },
      { code: 'logs.view', name: 'Lihat Riwayat Aktivitas', module: 'Audit Log', description: 'Melihat catatan audit aktivitas pengguna' },
      { code: 'settings.manage', name: 'Kelola Pengaturan Sekolah', module: 'Pengaturan', description: 'Mengubah identitas sekolah, NPSN, kop surat, dan tahun ajaran' },
      { code: 'settings.npsn', name: 'Ubah NPSN Resmi', module: 'Pengaturan', description: 'Kewenangan khusus mengubah NPSN sekolah' },
    ];

    const existingPerms = await db.select({ code: permissions.code }).from(permissions);
    const existingPermCodes = new Set(existingPerms.map((p) => p.code));
    const missingPerms = permsData.filter((p) => !existingPermCodes.has(p.code));
    if (missingPerms.length > 0) {
      await db.insert(permissions).values(missingPerms).onConflictDoNothing();

      const allRoles = await db.select().from(roles);
      const allPerms = await db.select().from(permissions);
      const roleMap = new Map(allRoles.map((r) => [r.code, r.id]));

      const kepsekCodes = new Set([
        'dashboard.view', 'archives.view', 'incoming.view', 'outgoing.view', 'outgoing.approve',
        'students.view', 'teachers.view', 'attendance.view', 'attendance.subject.view',
        'attendance.custom.view', 'holidays.view', 'logs.view',
      ]);
      const guruCodes = new Set([
        'dashboard.view', 'archives.view', 'students.view', 'teachers.view',
        'attendance.view', 'attendance.manage', 'attendance.subject.view', 'attendance.subject.manage',
        'attendance.custom.view', 'attendance.custom.manage', 'holidays.view', 'outgoing.view',
      ]);
      const guruMapelCodes = new Set([
        'dashboard.view', 'archives.view', 'students.view', 'teachers.view',
        'attendance.subject.view', 'attendance.subject.manage',
        'attendance.custom.view', 'attendance.custom.manage', 'holidays.view', 'outgoing.view',
      ]);
      const stafCodes = new Set([
        'dashboard.view', 'archives.view', 'archives.manage',
        'incoming.view', 'incoming.manage', 'outgoing.view', 'outgoing.create', 'letterheads.manage',
        'students.view', 'students.manage', 'teachers.view', 'teachers.manage',
        'attendance.view', 'attendance.subject.view', 'attendance.custom.view', 'attendance.custom.manage',
        'holidays.view', 'holidays.manage',
      ]);

      const rpValues: Array<{ roleId: number; permissionId: number }> = [];
      for (const p of allPerms) {
        if (!missingPerms.some((m) => m.code === p.code)) continue;
        const adminId = roleMap.get('admin');
        const kepsekId = roleMap.get('kepala_sekolah');
        const guruId = roleMap.get('guru');
        const guruMapelId = roleMap.get('guru_mapel');
        const stafId = roleMap.get('staf');
        if (adminId) rpValues.push({ roleId: adminId, permissionId: p.id });
        if (kepsekId && kepsekCodes.has(p.code)) rpValues.push({ roleId: kepsekId, permissionId: p.id });
        if (guruId && guruCodes.has(p.code)) rpValues.push({ roleId: guruId, permissionId: p.id });
        if (guruMapelId && guruMapelCodes.has(p.code)) rpValues.push({ roleId: guruMapelId, permissionId: p.id });
        if (stafId && stafCodes.has(p.code)) rpValues.push({ roleId: stafId, permissionId: p.id });
      }
      if (rpValues.length > 0) {
        await db.insert(rolePermissions).values(rpValues).onConflictDoNothing();
      }
    }

    // Ensure kepala_sekolah & guru_mapel get their full baseline if they were just inserted on an existing DB
    const allRolesNow = await db.select().from(roles);
    const allPermsNow = await db.select().from(permissions);
    const existingRp = await db.select().from(rolePermissions);
    const rpByRole = new Map<number, number>();
    for (const rp of existingRp) rpByRole.set(rp.roleId, (rpByRole.get(rp.roleId) ?? 0) + 1);
    for (const r of allRolesNow) {
      if ((rpByRole.get(r.id) ?? 0) === 0) {
        const allowSet =
          r.code === 'admin'
            ? new Set(allPermsNow.map((p) => p.code))
            : r.code === 'kepala_sekolah'
              ? new Set([
                  'dashboard.view', 'archives.view', 'incoming.view', 'outgoing.view', 'outgoing.approve',
                  'students.view', 'teachers.view', 'attendance.view', 'attendance.subject.view',
                  'attendance.custom.view', 'holidays.view', 'logs.view',
                ])
              : r.code === 'guru_mapel'
                ? new Set([
                    'dashboard.view', 'archives.view', 'students.view', 'teachers.view',
                    'attendance.subject.view', 'attendance.subject.manage',
                    'attendance.custom.view', 'attendance.custom.manage', 'holidays.view', 'outgoing.view',
                  ])
                : null;
        if (allowSet) {
          const vals = allPermsNow.filter((p) => allowSet.has(p.code)).map((p) => ({ roleId: r.id, permissionId: p.id }));
          if (vals.length > 0) await db.insert(rolePermissions).values(vals).onConflictDoNothing();
        }
      }
    }

    // 3. School settings defaults
    const [{ value: settingCount }] = await db.select({ value: count() }).from(schoolSettings);
    if (settingCount === 0) {
      await db
        .insert(schoolSettings)
        .values(
          Object.entries(DEFAULT_SCHOOL_SETTINGS).map(([k, v]) => ({
            settingKey: k,
            settingValue: v,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing();
    }

    // 4. Academic years & baseline classes (if empty)
    const [{ value: ayCount }] = await db.select({ value: count() }).from(academicYears);
    if (ayCount === 0) {
      await db
        .insert(academicYears)
        .values({
          name: '2025/2026',
          activeSemester: 'Genap',
          isActive: 0,
          startDate: '2025-07-14',
          endDate: '2026-06-20',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();

      const insertedAy = await db
        .insert(academicYears)
        .values({
          name: '2026/2027',
          activeSemester: 'Ganjil',
          isActive: 1,
          startDate: '2026-07-13',
          endDate: '2027-06-19',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning();

      const activeAyId =
        insertedAy[0]?.id ??
        (await db.select({ id: academicYears.id }).from(academicYears).where(eq(academicYears.name, '2026/2027')))[0]?.id;

      if (activeAyId) {
        const clsVals: Array<{
          name: string;
          gradeLevel: number;
          academicYearId: number;
          homeroomTeacher: string;
          createdAt: string;
          updatedAt: string;
        }> = [];
        for (let g = 1; g <= 6; g++) {
          for (const sec of ['A', 'B']) {
            clsVals.push({
              name: `${g}${sec}`,
              gradeLevel: g,
              academicYearId: activeAyId,
              homeroomTeacher: `Wali Kelas ${g}${sec}`,
              createdAt: now,
              updatedAt: now,
            });
          }
        }
        await db.insert(classes).values(clsVals).onConflictDoNothing();
      }
    }

    // 5. Archive categories
    const [{ value: catCount }] = await db.select({ value: count() }).from(archiveCategories);
    if (catCount === 0) {
      const cats = [
        ['Surat Keputusan (SK)', 'SK Kepala Sekolah, SK Pembagian Tugas, dan SK Panitia'],
        ['Surat Edaran', 'Surat edaran dinas maupun edaran internal sekolah'],
        ['Administrasi Guru', 'RPP, modul ajar, jadwal mengajar, dan perangkat guru'],
        ['Dokumen Siswa', 'Buku induk, mutasi siswa, dan berkas peserta didik'],
        ['Rapor & Evaluasi', 'Rekap nilai rapor dan hasil penilaian'],
        ['Kegiatan Sekolah', 'Proposal, laporan kegiatan, dan dokumentasi'],
        ['Data Inventaris', 'Daftar barang inventaris dan aset sekolah'],
        ['Dokumen Keuangan', 'Laporan BOS, RKAS, dan SPJ keuangan'],
        ['Kepegawaian', 'SKP, daftar hadir pegawai, dan berkas PTK'],
        ['Akreditasi', 'Instrumen dan dokumen pendukung akreditasi'],
        ['Berkas Lainnya', 'Dokumen administrasi umum lainnya'],
      ];
      await db
        .insert(archiveCategories)
        .values(cats.map(([name, description]) => ({ name, description, createdAt: now })))
        .onConflictDoNothing();
    }

    // 6. Seed Default Subjects (if empty)
    const [{ value: subjCount }] = await db.select({ value: count() }).from(subjects);
    if (subjCount === 0) {
      const defaultSubjects = [
        { code: 'PAI', name: 'Pendidikan Agama Islam dan Budi Pekerti', category: 'Agama' },
        { code: 'PJOK', name: 'Pendidikan Jasmani, Olahraga, dan Kesehatan', category: 'Muatan Wajib' },
        { code: 'PPKN', name: 'Pendidikan Pancasila', category: 'Muatan Wajib' },
        { code: 'BIND', name: 'Bahasa Indonesia', category: 'Muatan Wajib' },
        { code: 'MTK', name: 'Matematika', category: 'Muatan Wajib' },
        { code: 'IPAS', name: 'Ilmu Pengetahuan Alam dan Sosial', category: 'Muatan Wajib' },
        { code: 'SBDP', name: 'Seni Budaya dan Prakarya', category: 'Muatan Wajib' },
        { code: 'BING', name: 'Bahasa Inggris', category: 'Muatan Pilihan' },
        { code: 'PLBJ', name: 'Pendidikan Lingkungan dan Budaya Jakarta', category: 'Muatan Lokal' },
      ];
      await db
        .insert(subjects)
        .values(defaultSubjects.map((s) => ({ ...s, isActive: 1, createdAt: now, updatedAt: now })))
        .onConflictDoNothing();
    }

    // 7. Seed 2 Official Letterheads matching Reference Photo 1 & Photo 2
    const [{ value: lhCount }] = await db.select({ value: count() }).from(letterheads);
    if (lhCount === 0) {
      await db
        .insert(letterheads)
        .values([
          {
            code: 'kop_surat_1',
            name: 'Kop Surat 1 (Dua Logo + Kode Pos Kanan — Format Foto 1)',
            isDefault: 0,
            mode: 'template',
            line1: 'PEMERINTAH PROVINSI DAERAH KHUSUS IBUKOTA JAKARTA',
            line2: '',
            line3: 'SDN DURI KOSAMBI 04 PAGI',
            addressLine1: 'JL. RAYA DURI KOSAMBI RT.10/02, NO TLP. 02138764245',
            addressLine2: 'CENGKARENG, JAKARTA BARAT',
            postalCode: '11750',
            phone: '02138764245',
            email: 'sekdasneg04@gmail.com',
            showNpsn: 0,
            showPostalRight: 1,
            leftLogoPath: '/assets/logo-jaya-raya.jpg',
            rightLogoPath: '/assets/aistudio/WhatsApp_Image_2026-12-05_at_22.37.02__9__1d9cb566.jpeg',
            showRightLogo: 1,
            customImagePath: '',
            ruleStyle: 'double',
            fontFamily: 'sans',
            configJson: JSON.stringify({
              leftLogoWidthPx: 66,
              rightLogoWidthPx: 64,
              fontSizeLine1Pt: 11,
              fontSizeLine2Pt: 11,
              fontSizeLine3Pt: 16,
              fontSizeAddressPt: 10,
              lineSpacing: 1.15,
              alignment: 'center',
              photo1ExactHeader: true,
            }),
            isActive: 1,
            updatedAt: now,
          },
          {
            code: 'kop_surat_2',
            name: 'Kop Surat 2 (Logo Jaya Raya Kiri + Dinas Pendidikan — Format Foto 2)',
            isDefault: 1,
            mode: 'template',
            line1: 'PEMERINTAH PROVINSI DAERAH KHUSUS IBUKOTA JAKARTA',
            line2: 'DINAS PENDIDIKAN',
            line3: 'SD NEGERI DURI KOSAMBI 04 PG',
            addressLine1: 'Jalan Raya Duri Kosambi No.34 Rt. 010/02 Kel. Duri Kosambi',
            addressLine2: 'Kec. Cengkareng Jakarta Barat 11750',
            postalCode: '11750',
            phone: '(021) 38764245',
            email: 'sekdasneg04@gmail.com',
            showNpsn: 0,
            showPostalRight: 0,
            leftLogoPath: '/assets/logo-jaya-raya.jpg',
            rightLogoPath: '/assets/aistudio/WhatsApp_Image_2026-12-05_at_22.37.02__9__1d9cb566.jpeg',
            showRightLogo: 0,
            customImagePath: '',
            ruleStyle: 'triple',
            fontFamily: 'times',
            configJson: JSON.stringify({
              leftLogoWidthPx: 68,
              rightLogoWidthPx: 64,
              fontSizeLine1Pt: 11.5,
              fontSizeLine2Pt: 11.5,
              fontSizeLine3Pt: 20,
              fontSizeAddressPt: 10.5,
              lineSpacing: 1.15,
              alignment: 'center',
              photo1ExactHeader: false,
            }),
            isActive: 1,
            updatedAt: now,
          },
        ])
        .onConflictDoNothing();
    }

    // 8. Non-destructive upgrade of letter templates:
    // Deactivate deprecated legacy codes (preserve FK on historical outgoing_letters!) and insert/sync new templates.
    if (OLD_DEACTIVATED_TEMPLATE_CODES.length > 0) {
      await db
        .update(letterTemplates)
        .set({ isActive: 0, updatedAt: now })
        .where(inArray(letterTemplates.code, OLD_DEACTIVATED_TEMPLATE_CODES));
    }

    const existingTemplates = await db
      .select({ id: letterTemplates.id, code: letterTemplates.code })
      .from(letterTemplates);
    const existingCodeMap = new Map(existingTemplates.map((t) => [t.code, t.id]));

    for (const tpl of ALL_NEW_LETTER_TEMPLATES) {
      const tableConfigJson = tpl.tableConfig ? JSON.stringify(tpl.tableConfig) : null;
      const pageConfigJson = tpl.pageConfig ? JSON.stringify(tpl.pageConfig) : null;
      if (!existingCodeMap.has(tpl.code)) {
        await db
          .insert(letterTemplates)
          .values({
            code: tpl.code,
            name: tpl.name,
            description: tpl.description,
            category: tpl.category,
            layoutStyle: tpl.layoutStyle,
            defaultPaperSize: tpl.defaultPaperSize,
            defaultNature: tpl.defaultNature,
            defaultOpening: tpl.defaultOpening,
            defaultBodyHtml: tpl.defaultBodyHtml,
            defaultClosing: tpl.defaultClosing,
            tableConfig: tableConfigJson,
            pageConfigJson,
            requiresHeadmasterApproval: tpl.requiresHeadmasterApproval,
            isActive: 1,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing();
      } else {
        await db
          .update(letterTemplates)
          .set({
            description: tpl.description,
            category: tpl.category,
            tableConfig: tableConfigJson,
            pageConfigJson,
            isActive: 1,
          })
          .where(eq(letterTemplates.code, tpl.code));
      }
    }

    // 9. Seed 5 Custom Attendance Templates (Ujian, Ujian Praktik, Try Out TKA, Kegiatan, Rapat)
    const [{ value: catAttCount }] = await db.select({ value: count() }).from(customAttendanceTemplates);
    if (catAttCount === 0) {
      const defaults = [
        {
          code: 'CUST_UJIAN',
          name: 'Daftar Hadir Ujian / Asesmen',
          activityType: 'Ujian',
          description: 'Daftar hadir peserta ujian tertulis dengan kolom No Peserta, Nama, Kelas, Kehadiran, dan Tanda Tangan.',
          defaultRowHeight: 24,
          columns: [
            { key: 'no_peserta', label: 'No. Peserta / NIS', widthPercent: 16, align: 'center', required: true, sourceField: 'nis' },
            { key: 'nama', label: 'Nama Lengkap Siswa', widthPercent: 34, align: 'left', required: true, sourceField: 'full_name' },
            { key: 'kelas', label: 'Kelas', widthPercent: 10, align: 'center', required: false, sourceField: 'class_name' },
            { key: 'hadir', label: 'Status (H/S/I/A)', widthPercent: 14, align: 'center', required: false, sourceField: 'status' },
            { key: 'ttd', label: 'Tanda Tangan', widthPercent: 26, align: 'center', required: false, sourceField: 'signature' },
          ],
        },
        {
          code: 'CUST_UJIAN_PRAKTIK',
          name: 'Daftar Hadir Ujian Praktik',
          activityType: 'Ujian Praktik',
          description: 'Daftar hadir ujian praktik lengkap dengan kolom sesi/materi praktik, nilai/status, dan tanda tangan.',
          defaultRowHeight: 26,
          columns: [
            { key: 'nis', label: 'NIS', widthPercent: 12, align: 'center', required: true, sourceField: 'nis' },
            { key: 'nama', label: 'Nama Peserta Didik', widthPercent: 30, align: 'left', required: true, sourceField: 'full_name' },
            { key: 'kelas', label: 'Kelas', widthPercent: 10, align: 'center', required: false, sourceField: 'class_name' },
            { key: 'sesi', label: 'Sesi / Materi', widthPercent: 18, align: 'center', required: false, sourceField: 'custom' },
            { key: 'nilai', label: 'Nilai / Ket.', widthPercent: 12, align: 'center', required: false, sourceField: 'score' },
            { key: 'ttd', label: 'Tanda Tangan', widthPercent: 18, align: 'center', required: false, sourceField: 'signature' },
          ],
        },
        {
          code: 'CUST_TRYOUT_TKA',
          name: 'Daftar Hadir Try Out TKA',
          activityType: 'Try Out TKA',
          description: 'Formulir daftar hadir peserta Try Out / Tes Kemampuan Akademik.',
          defaultRowHeight: 24,
          columns: [
            { key: 'nisn', label: 'NISN', widthPercent: 16, align: 'center', required: true, sourceField: 'nisn' },
            { key: 'nama', label: 'Nama Peserta', widthPercent: 32, align: 'left', required: true, sourceField: 'full_name' },
            { key: 'kelas', label: 'Kelas', widthPercent: 10, align: 'center', required: false, sourceField: 'class_name' },
            { key: 'ruang', label: 'Ruang / Sesi', widthPercent: 14, align: 'center', required: false, sourceField: 'custom' },
            { key: 'ttd', label: 'Tanda Tangan', widthPercent: 28, align: 'center', required: false, sourceField: 'signature' },
          ],
        },
        {
          code: 'CUST_KEGIATAN',
          name: 'Daftar Hadir Kegiatan Sekolah / Ekstrakurikuler',
          activityType: 'Kegiatan Sekolah',
          description: 'Daftar hadir peserta lomba, upacara, ekskul, atau kegiatan luar kelas.',
          defaultRowHeight: 22,
          columns: [
            { key: 'nis', label: 'NIS', widthPercent: 14, align: 'center', required: false, sourceField: 'nis' },
            { key: 'nama', label: 'Nama Siswa', widthPercent: 32, align: 'left', required: true, sourceField: 'full_name' },
            { key: 'kelas', label: 'Kelas', widthPercent: 10, align: 'center', required: false, sourceField: 'class_name' },
            { key: 'status', label: 'Kehadiran', widthPercent: 16, align: 'center', required: false, sourceField: 'status' },
            { key: 'catatan', label: 'Keterangan', widthPercent: 28, align: 'left', required: false, sourceField: 'notes' },
          ],
        },
        {
          code: 'CUST_RAPAT',
          name: 'Daftar Hadir Rapat Guru / Orang Tua / Panitia',
          activityType: 'Rapat',
          description: 'Daftar hadir rapat dinas guru, rapat wali murid, atau panitia sekolah.',
          defaultRowHeight: 26,
          columns: [
            { key: 'nama', label: 'Nama Peserta Rapat', widthPercent: 34, align: 'left', required: true, sourceField: 'full_name' },
            { key: 'unsur', label: 'Jabatan / Unsur / Wali Kelas', widthPercent: 26, align: 'left', required: false, sourceField: 'custom' },
            { key: 'kontak', label: 'No. HP / Ket.', widthPercent: 16, align: 'center', required: false, sourceField: 'notes' },
            { key: 'ttd', label: 'Tanda Tangan', widthPercent: 24, align: 'center', required: false, sourceField: 'signature' },
          ],
        },
      ];
      await db
        .insert(customAttendanceTemplates)
        .values(
          defaults.map((d) => ({
            code: d.code,
            name: d.name,
            activityType: d.activityType,
            description: d.description,
            columnsJson: JSON.stringify(d.columns),
            defaultRowHeight: d.defaultRowHeight,
            isActive: 1,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing();
    }

    // 10. Default F4 Landscape print settings
    await db
      .insert(attendancePrintSettings)
      .values({
        scopeKey: 'default',
        paperSize: 'F4',
        orientation: 'landscape',
        fitOnePage: 1,
        shrinkPercent: 100,
        rowHeightPx: 18,
        fontSizePt: 8,
        marginsJson: JSON.stringify({ top: 8, bottom: 8, left: 8, right: 8 }),
        optionsJson: JSON.stringify({ showTotals: true, showSignatures: true, showHolidaysGray: true }),
        updatedAt: now,
      })
      .onConflictDoNothing();

    // Ensure new Google security settings keys exist even on migrated databases
    for (const key of ['google_login_enabled', 'google_allowed_domains', 'google_allowed_emails']) {
      await db
        .insert(schoolSettings)
        .values({
          settingKey: key,
          settingValue: DEFAULT_SCHOOL_SETTINGS[key],
          updatedAt: now,
        })
        .onConflictDoNothing();
    }

    seededOnceInProcess = true;
  }, 'Gagal menginisialisasi data dasar sekolah.');
}

