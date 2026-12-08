# SISTEM INFORMASI ADMINISTRASI TERPADU
## SD NEGERI DURI KOSAMBI 04 PAGI (NPSN: 20202080)

Aplikasi web administrasi sekolah full-stack untuk menunjang operasional harian kepala sekolah, guru, tenaga kependidikan, operator sekolah, dan staf administrasi di **SD Negeri Duri Kosambi 04 Pagi**.

---

## Identitas Resmi Sekolah
- **Nama Sekolah**: SD NEGERI DURI KOSAMBI 04 PAGI
- **NPSN**: 20202080
- **Jenjang / Status**: SD / Negeri
- **Alamat**: Jalan Raya Duri Kosambi No.34 Rt. 010/02 Kel. Duri Kosambi, Kec. Cengkareng, Jakarta Barat 11750
- **Telepon**: (021) 38764245
- **Email**: sekdasneg04@gmail.com
- **Zona Waktu**: `Asia/Jakarta` (WIB)

---

## Modul Utama Aplikasi
1. **Dashboard Utama** — Statistik langsung dari database (arsip, surat masuk, surat keluar, siswa, pengguna, dan absensi hari ini), 4 grafik interaktif Chart.js, pintasan tindakan, dan aktivitas terbaru.
2. **Manajemen Arsip Sekolah** — Unggah drag & drop multi-file (PDF, DOC/DOCX, XLS/XLSX, JPG/PNG), kategori & tag, filter rentang tanggal, pratinjau PDF/gambar, ganti file, dan pagination.
3. **Surat Masuk** — Pencatatan nomor agenda otomatis, status tindak lanjut, unggah & pratinjau scan surat, riwayat perubahan, serta cetak daftar agenda.
4. **Surat Keluar & Buat Surat Otomatis** — 10 template surat resmi, editor teks lengkap, penomoran otomatis berbasis bulan Romawi `[NOMOR]/[KODE]/[BULAN]/[TAHUN]` anti-duplikasi, pratinjau A4 real-time sesuai kop surat PDF referensi, persetujuan kepala sekolah, serta unduh PDF & cetak langsung.
5. **Data Siswa** — Master data terintegrasi (NIS/NISN unik), pindah/naik kelas/lulus massal, unduh template Excel, impor Excel dengan validasi pratinjau sebelum simpan, serta ekspor Excel.
6. **Absensi Siswa Harian & Laporan Absensi** — Pilih kelas & tanggal untuk memuat daftar siswa otomatis, tombol "Tandai Semua Hadir", penanda hari libur/tanpa KBM (dibedakan dari Alpha), matriks bulanan, rekap per siswa & per kelas, serta 5 mode ekspor Excel resmi ber-NPSN.
7. **Pencarian Global** — Pencarian cepat dengan debounce pada header dan halaman khusus yang difilter otomatis sesuai hak akses akun.
8. **Manajemen Pengguna & Hak Akses** — Pembuatan akun Admin, Guru, dan Staf, reset password, penugasan kelas untuk Guru, serta matriks izin per role.
9. **Backup & Restore** — Pencadangan penuh (snapshot database SQLite + seluruh berkas unggahan) ke dalam file `.zip` terverifikasi SHA-256, disertai cadangan pengaman otomatis sebelum proses restore.
10. **Riwayat Aktivitas (Audit Log)** — Catatan permanen aktivitas pengguna dengan filter modul dan kata kunci.
11. **Pengaturan Aplikasi** — Pengaturan identitas sekolah, NPSN (dilindungi kewenangan khusus), logo sekolah, kop surat, penandatangan, tanda tangan digital, stempel, serta tahun ajaran & kelas.

---

## Aturan Perhitungan Absensi
- Hanya sesi hari belajar aktif (`is_holiday = 0`) yang telah diinput statusnya (`H`, `S`, `I`, `A`) yang dihitung ke dalam **Total Hari Efektif Tercatat**.
- Tanggal yang belum diinput (`-`) dan tanggal yang ditandai **Hari Libur / Tanpa KBM** (`L`) **tidak pernah dihitung sebagai Alpha (`A`)**.
- **Persentase Kehadiran** = `(Total Hadir / Total Hari Efektif Tercatat) × 100%` (dibulatkan 1 angka desimal).

---

## Panduan Instalasi & Menjalankan Aplikasi (Windows & Jaringan Lokal Sekolah)

### 1. Prasyarat
- **Node.js versi 22.x LTS** (unduh dari [nodejs.org](https://nodejs.org)).
- Browser modern (Google Chrome / Microsoft Edge).

### 2. Langkah Instalasi di Windows
1. Ekstrak folder proyek ke direktori lokal (misal `C:\school-admin`).
2. Buka **Command Prompt** atau **PowerShell** di dalam folder proyek.
3. Instal seluruh dependensi:
   ```cmd
   npm install
   ```
4. Salin `.env.example` menjadi `.env`:
   ```cmd
   copy .env.example .env
   ```
   Sesuaikan `SESSION_SECRET` dengan string acak panjang untuk lingkungan produksi. (Biarkan `ADMIN_INITIAL_PASSWORD` kosong jika ingin membuat akun Admin pertama langsung melalui halaman web.)
5. Bangun aplikasi frontend untuk produksi:
   ```cmd
   npm run build
   ```
6. Jalankan aplikasi:
   ```cmd
   npm start
   ```
   Untuk mode pengembangan:
   ```cmd
   npm run dev
   ```
7. Buka browser dan akses:
   ```
   http://localhost:3000
   ```

### 3. Membuat Akun Administrator Pertama
- Saat aplikasi pertama kali dibuka, halaman **Aktivasi Akun Administrator Pertama** akan tampil secara otomatis.
- Masukkan nama lengkap, username (default `admin`), email resmi, dan kata sandi (minimal 8 karakter).
- Setelah aktif, halaman tersebut terkunci permanen dan aplikasi beralih ke halaman Login standar. Akun Guru dan Staf dapat ditambahkan melalui menu **Manajemen Pengguna**.

### 4. Menjalankan di Jaringan Lokal Sekolah (LAN)
Agar komputer tata usaha, ruang guru, dan kepala sekolah dapat mengakses aplikasi secara bersamaan:
1. Pastikan komputer server terhubung ke jaringan Wi-Fi/LAN sekolah dengan IP statis (misal `192.168.1.50`).
2. Buka port **3000** pada Windows Defender Firewall (Inbound Rule TCP port `3000`).
3. Jalankan server (`npm start` — server otomatis mendengarkan di `0.0.0.0:3000`).
4. Komputer klien di jaringan yang sama cukup membuka browser ke:
   ```
   http://192.168.1.50:3000
   ```

### 5. Panduan Backup & Pemulihan (Restore)
- **Backup Rutin**: Buka menu **Backup dan Restore** → klik **Buat & Simpan Backup ZIP** → unduh file `.zip` dan simpan di penyimpanan eksternal.
- **Pemulihan Saat Gagal / Pindah Komputer**: Unggah file `.zip` pada bagian **Pulihkan Data (Restore)**. Sistem memeriksa integritas SHA-256 dan struktur tabel SQLite terlebih dahulu, lalu membuat cadangan pengaman otomatis (`pre_restore`) sebelum mengganti database. Jika file tidak valid, data lama tetap aman tidak tersentuh.

---

## Pengujian Otomatis
Jalankan rangkaian unit test & integration test:
```bash
npm test
```
