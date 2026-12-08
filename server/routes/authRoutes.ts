import { Router } from 'express';
import { eq, or, sql } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import { users } from '../../src/db/schema.ts';
import {
  authenticateWithPassword,
  getSessionSigningSecret,
} from '../../src/db/users.ts';
import {
  getClientIp,
  getSchoolSettingsMap,
  logActivity,
  requireAuth,
  verifyBearerUser,
} from '../middleware/auth.ts';
import {
  createSignedSessionToken,
  getJakartaNowISO,
  hashPassword,
  verifyPassword,
} from '../utils/domain.ts';

export const authRouter = Router();

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
    return true;
  }
  if (entry.count >= 15) {
    return false;
  }
  entry.count += 1;
  return true;
}

authRouter.get('/status', async (req, res) => {
  try {
    const settings = await getSchoolSettingsMap();
    const resolved = await verifyBearerUser(req);

    const authenticated = resolved.status === 'ok';
    const user = resolved.status === 'ok' ? resolved.user : null;

    res.json({
      needsInitialSetup: false,
      authenticated,
      googleLoginEnabled: settings.google_login_enabled !== '0',
      authError:
        resolved.status === 'inactive'
          ? 'Akun Anda sedang dinonaktifkan. Hubungi Administrator sekolah.'
          : resolved.status === 'policy_blocked'
            ? resolved.message
            : resolved.status === 'unauthorized'
              ? `Akun Google (${resolved.email}) belum terdaftar. Hubungi Administrator untuk menambahkan email Google Anda di Manajemen Pengguna.`
              : null,
      user,
      settings: authenticated ? settings : null,
      school: {
        school_name: settings.school_name || 'SD NEGERI DURI KOSAMBI 04 PAGI',
        npsn: settings.npsn || '20202080',
        jenjang: settings.jenjang || 'SD',
        status_sekolah: settings.status_sekolah || 'Negeri',
        logo_path: settings.logo_path || '/assets/aistudio/WhatsApp_Image_2026-12-05_at_22.37.02__9__1d9cb566.jpeg',
      },
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || 'Gagal memeriksa status sistem.' });
  }
});

authRouter.post('/login', async (req, res) => {
  try {
    const ip = getClientIp(req);
    if (!checkLoginRateLimit(ip)) {
      res.status(429).json({
        error: 'Terlalu banyak percobaan login yang gagal. Silakan tunggu 5 menit sebelum mencoba lagi.',
      });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      res.status(400).json({ error: 'Username atau email serta kata sandi wajib diisi.' });
      return;
    }

    const outcome = await authenticateWithPassword(username, password);
    if (outcome.status === 'inactive') {
      res.status(403).json({ error: 'Akun Anda sedang dinonaktifkan. Hubungi Administrator sekolah.' });
      return;
    }
    if (outcome.status !== 'ok') {
      res.status(401).json({ error: 'Username/email atau kata sandi salah.' });
      return;
    }

    loginAttempts.delete(ip);
    const secret = await getSessionSigningSecret();
    const token = createSignedSessionToken(
      { userId: outcome.user.id, username: outcome.user.username },
      secret,
    );
    const settings = await getSchoolSettingsMap();

    await logActivity({
      user: outcome.user,
      action: 'Login ke sistem dengan Username & Kata Sandi',
      module: 'Autentikasi',
      entityType: 'user',
      entityId: outcome.user.id,
      details: `Pengguna ${outcome.user.fullName} (@${outcome.user.username}) masuk ke aplikasi`,
      ipAddress: ip,
    });

    res.json({ token, user: outcome.user, settings });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || 'Gagal memproses login.' });
  }
});

authRouter.post('/change-password', requireAuth, async (req, res) => {
  try {
    const currentPassword = String(req.body?.current_password || '');
    const newPassword = String(req.body?.new_password || '');
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'Kata sandi baru minimal 8 karakter.' });
      return;
    }

    const row = await safeDbQuery(async () => {
      const rows = await db
        .select({ id: users.id, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, req.authUser!.id))
        .limit(1);
      return rows[0];
    }, 'Gagal memeriksa akun pengguna.');

    if (!row) {
      res.status(404).json({ error: 'Akun tidak ditemukan.' });
      return;
    }

    if (row.passwordHash && !verifyPassword(currentPassword, row.passwordHash)) {
      res.status(400).json({ error: 'Kata sandi saat ini tidak sesuai.' });
      return;
    }

    await safeDbQuery(async () => {
      await db
        .update(users)
        .set({ passwordHash: hashPassword(newPassword), updatedAt: getJakartaNowISO() })
        .where(eq(users.id, row.id));
    }, 'Gagal menyimpan kata sandi baru.');

    await logActivity({
      user: req.authUser,
      action: 'Mengubah kata sandi akun sendiri',
      module: 'Autentikasi',
      entityType: 'user',
      entityId: row.id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, message: 'Kata sandi Anda berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || 'Gagal memperbarui kata sandi.' });
  }
});

authRouter.post('/forgot-password', async (req, res) => {
  try {
    const identifier = String(req.body?.identifier || '').trim().toLowerCase();
    if (!identifier) {
      res.status(400).json({ error: 'Masukkan username atau email terdaftar.' });
      return;
    }

    const matched = await safeDbQuery(async () => {
      const rows = await db
        .select({ id: users.id, username: users.username, fullName: users.fullName })
        .from(users)
        .where(or(sql`lower(${users.username}) = ${identifier}`, sql`lower(${users.email}) = ${identifier}`))
        .limit(1);
      return rows[0];
    }, 'Gagal memproses permintaan lupa kata sandi.');

    if (matched) {
      await logActivity({
        userName: matched.fullName,
        roleName: 'Pengguna',
        action: 'Permintaan pengaturan ulang kata sandi',
        module: 'Autentikasi',
        entityType: 'user',
        entityId: matched.id,
        details: `Permintaan reset kata sandi untuk akun @${matched.username}`,
        ipAddress: getClientIp(req),
      });
    }

    res.json({
      ok: true,
      message:
        'Permintaan pengaturan ulang kata sandi telah dicatat. Silakan hubungi Administrator sekolah untuk mereset kata sandi Anda, atau masuk melalui tombol Google jika email Google Anda telah terdaftar.',
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || 'Gagal memproses permintaan.' });
  }
});

authRouter.get('/me', requireAuth, async (req, res) => {
  try {
    const settings = await getSchoolSettingsMap();
    res.json({
      user: req.authUser,
      school: settings,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || 'Gagal memuat profil pengguna.' });
  }
});

authRouter.post('/session-verify', requireAuth, async (req, res) => {
  try {
    const settings = await getSchoolSettingsMap();
    await logActivity({
      user: req.authUser,
      action: 'Login ke sistem dengan akun Google',
      module: 'Autentikasi',
      entityType: 'user',
      entityId: req.authUser!.id,
      details: `Pengguna ${req.authUser!.fullName} (${req.authUser!.email || req.authUser!.username}) masuk ke aplikasi`,
      ipAddress: getClientIp(req),
    });
    res.json({ user: req.authUser, settings });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || 'Gagal memverifikasi sesi.' });
  }
});

authRouter.post('/logout', async (req, res) => {
  try {
    const resolved = await verifyBearerUser(req);
    if (resolved.status === 'ok') {
      await logActivity({
        user: resolved.user,
        action: 'Logout dari sistem',
        module: 'Autentikasi',
        entityType: 'user',
        entityId: resolved.user.id,
        ipAddress: getClientIp(req),
      });
    }
    res.json({ ok: true });
  } catch {
    res.json({ ok: true });
  }
});

