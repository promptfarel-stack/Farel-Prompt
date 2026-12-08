import type { NextFunction, Request, Response } from 'express';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import {
  getOrCreateUserFromFirebase,
  getSchoolSettingsMap,
  getSessionSigningSecret,
  getUserAuthById,
  logActivity,
  type AuthUser,
} from '../../src/db/users.ts';
import { SESSION_TOKEN_PREFIX, verifySignedSessionToken } from '../utils/domain.ts';

export { getSchoolSettingsMap, logActivity, type AuthUser };

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      firebaseUid?: string;
    }
  }
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export async function verifyBearerUser(req: Request): Promise<
  | { status: 'missing' }
  | { status: 'invalid' }
  | { status: 'inactive' }
  | { status: 'unauthorized'; email: string }
  | { status: 'policy_blocked'; message: string }
  | { status: 'ok'; user: AuthUser; uid: string }
> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { status: 'missing' };
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return { status: 'missing' };
  }

  // 1. Custom Username & Password Signed Session Token
  if (token.startsWith(SESSION_TOKEN_PREFIX)) {
    try {
      const secret = await getSessionSigningSecret();
      const verified = verifySignedSessionToken(token, secret);
      if (!verified) {
        return { status: 'invalid' };
      }
      const outcome = await getUserAuthById(verified.userId);
      if (outcome.status === 'missing') return { status: 'invalid' };
      if (outcome.status === 'inactive') return { status: 'inactive' };
      return { status: 'ok', user: outcome.user, uid: outcome.user.uid || `local:${outcome.user.id}` };
    } catch {
      return { status: 'invalid' };
    }
  }

  // 2. Firebase Google ID Token
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch {
    return { status: 'invalid' };
  }

  const outcome = await getOrCreateUserFromFirebase({
    uid: decoded.uid,
    email: decoded.email || '',
    displayName: typeof decoded.name === 'string' ? decoded.name : null,
  });

  if (outcome.status === 'inactive') return { status: 'inactive' };
  if (outcome.status === 'policy_blocked') return { status: 'policy_blocked', message: outcome.message };
  if (outcome.status === 'unauthorized') return { status: 'unauthorized', email: outcome.email };
  return { status: 'ok', user: outcome.user, uid: decoded.uid };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const resolved = await verifyBearerUser(req);
    if (resolved.status === 'missing' || resolved.status === 'invalid') {
      res.status(401).json({ error: 'Sesi login tidak valid atau telah berakhir. Silakan masuk kembali.' });
      return;
    }
    if (resolved.status === 'inactive') {
      res.status(403).json({ error: 'Akun Anda sedang dinonaktifkan. Hubungi Administrator sekolah.' });
      return;
    }
    if (resolved.status === 'policy_blocked') {
      res.status(403).json({ error: resolved.message });
      return;
    }
    if (resolved.status === 'unauthorized') {
      res.status(403).json({
        error: `Akun Google (${resolved.email}) belum terdaftar di sistem sekolah. Hubungi Administrator untuk mendaftarkan email Google Anda di Manajemen Pengguna.`,
      });
      return;
    }
    req.authUser = resolved.user;
    req.firebaseUid = resolved.uid;
    next();
  } catch (err) {
    res.status(500).json({ error: (err as Error).message || 'Gagal memverifikasi autentikasi.' });
  }
}

export function requirePermission(permissionCode: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Autentikasi diperlukan.' });
      return;
    }
    if (req.authUser.roleCode === 'admin' || req.authUser.permissions.includes(permissionCode)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Anda tidak memiliki izin untuk melakukan tindakan ini.' });
  };
}

export function requireRole(allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Autentikasi diperlukan.' });
      return;
    }
    if (!allowedRoles.includes(req.authUser.roleCode)) {
      res.status(403).json({ error: 'Akses ditolak untuk peran akun Anda.' });
      return;
    }
    next();
  };
}
