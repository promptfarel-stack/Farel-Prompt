import crypto from 'node:crypto';
import { eq, isNull, ne, or, sql } from 'drizzle-orm';
import { db, safeDbQuery } from './index.ts';
import {
  activityLogs,
  permissions,
  rolePermissions,
  roles,
  schoolSettings,
  userPermissions,
  users,
} from './schema.ts';
import { DEFAULT_SCHOOL_SETTINGS, ensureBaseSeeded } from './seedDefaults.ts';
import {
  getJakartaNowISO,
  validateGoogleLoginPolicy,
  verifyPassword,
} from '../../server/utils/domain.ts';

export interface AuthUser {
  id: number;
  uid: string | null;
  username: string;
  fullName: string;
  email: string | null;
  nip: string | null;
  position: string | null;
  roleId: number;
  roleCode: 'admin' | 'kepala_sekolah' | 'guru' | 'guru_mapel' | 'staf' | string;
  roleName: string;
  assignedClassIds: number[];
  assignedSubjectIds: number[];
  teacherStaffId: number | null;
  avatarPath: string | null;
  permissions: string[];
}

export async function getEffectivePermissions(userId: number, roleId: number): Promise<string[]> {
  return safeDbQuery(async () => {
    const baseRows = await db
      .select({ code: permissions.code })
      .from(permissions)
      .innerJoin(rolePermissions, eq(rolePermissions.permissionId, permissions.id))
      .where(eq(rolePermissions.roleId, roleId));

    const permSet = new Set(baseRows.map((r) => r.code));

    const overrideRows = await db
      .select({ code: permissions.code, granted: userPermissions.granted })
      .from(userPermissions)
      .innerJoin(permissions, eq(permissions.id, userPermissions.permissionId))
      .where(eq(userPermissions.userId, userId));

    for (const ov of overrideRows) {
      if (ov.granted === 1) permSet.add(ov.code);
      else permSet.delete(ov.code);
    }
    return Array.from(permSet);
  }, 'Gagal memuat hak akses pengguna.');
}

function parseClassIds(raw: string | null): number[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (Array.isArray(parsed)) {
      return parsed.map(Number).filter((n) => Number.isFinite(n));
    }
  } catch {
    // ignore
  }
  return [];
}

let cachedSessionSecret = '';

export async function getSessionSigningSecret(): Promise<string> {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  if (cachedSessionSecret) return cachedSessionSecret;

  await ensureBaseSeeded();
  const secret = await safeDbQuery(async () => {
    const existing = await db
      .select({ settingValue: schoolSettings.settingValue })
      .from(schoolSettings)
      .where(eq(schoolSettings.settingKey, 'internal_session_secret'))
      .limit(1);

    if (existing[0]?.settingValue) {
      return existing[0].settingValue;
    }

    const generated = crypto.randomBytes(32).toString('hex');
    const now = getJakartaNowISO();
    await db
      .insert(schoolSettings)
      .values({
        settingKey: 'internal_session_secret',
        settingValue: generated,
        updatedAt: now,
      })
      .onConflictDoNothing();

    const reloaded = await db
      .select({ settingValue: schoolSettings.settingValue })
      .from(schoolSettings)
      .where(eq(schoolSettings.settingKey, 'internal_session_secret'))
      .limit(1);

    return reloaded[0]?.settingValue || generated;
  }, 'Gagal menyiapkan kunci sesi sistem.');

  cachedSessionSecret = secret;
  return secret;
}

async function buildAuthUser(row: {
  id: number;
  uid: string | null;
  username: string;
  fullName: string;
  email: string | null;
  nip: string | null;
  position: string | null;
  roleId: number;
  roleCode: string;
  roleName: string;
  assignedClassIds: string | null;
  assignedSubjectIds?: string | null;
  avatarPath: string | null;
}): Promise<AuthUser> {
  const perms = await getEffectivePermissions(row.id, row.roleId);
  const { teachersStaff } = await import('./schema.ts');
  const teacherRows = await db
    .select({ id: teachersStaff.id })
    .from(teachersStaff)
    .where(eq(teachersStaff.userId, row.id))
    .limit(1);

  return {
    id: row.id,
    uid: row.uid,
    username: row.username,
    fullName: row.fullName,
    email: row.email,
    nip: row.nip,
    position: row.position,
    roleId: row.roleId,
    roleCode: row.roleCode,
    roleName: row.roleName,
    assignedClassIds: parseClassIds(row.assignedClassIds),
    assignedSubjectIds: parseClassIds(row.assignedSubjectIds ?? '[]'),
    teacherStaffId: teacherRows[0]?.id ?? null,
    avatarPath: row.avatarPath,
    permissions: perms,
  };
}

export async function getUserAuthById(
  userId: number,
): Promise<{ status: 'ok'; user: AuthUser } | { status: 'inactive' } | { status: 'missing' }> {
  await ensureBaseSeeded();
  return safeDbQuery(async () => {
    const rows = await db
      .select({
        id: users.id,
        uid: users.uid,
        username: users.username,
        fullName: users.fullName,
        email: users.email,
        nip: users.nip,
        position: users.position,
        roleId: users.roleId,
        roleCode: roles.code,
        roleName: roles.name,
        assignedClassIds: users.assignedClassIds,
        assignedSubjectIds: users.assignedSubjectIds,
        avatarPath: users.avatarPath,
        isActive: users.isActive,
      })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(eq(users.id, userId))
      .limit(1);

    const row = rows[0];
    if (!row) return { status: 'missing' as const };
    if (row.isActive !== 1) return { status: 'inactive' as const };
    const authUser = await buildAuthUser(row);
    return { status: 'ok' as const, user: authUser };
  }, 'Gagal memuat data sesi pengguna.');
}

export async function authenticateWithPassword(
  identifier: string,
  password: string,
): Promise<{ status: 'ok'; user: AuthUser } | { status: 'inactive' } | { status: 'invalid' }> {
  await ensureBaseSeeded();
  const cleanId = identifier.trim().toLowerCase();
  if (!cleanId || !password) return { status: 'invalid' };

  return safeDbQuery(async () => {
    const rows = await db
      .select({
        id: users.id,
        uid: users.uid,
        username: users.username,
        fullName: users.fullName,
        email: users.email,
        nip: users.nip,
        position: users.position,
        passwordHash: users.passwordHash,
        roleId: users.roleId,
        roleCode: roles.code,
        roleName: roles.name,
        assignedClassIds: users.assignedClassIds,
        assignedSubjectIds: users.assignedSubjectIds,
        avatarPath: users.avatarPath,
        isActive: users.isActive,
      })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(or(sql`lower(${users.username}) = ${cleanId}`, sql`lower(${users.email}) = ${cleanId}`))
      .limit(1);

    const row = rows[0];
    if (!row || !row.passwordHash) {
      return { status: 'invalid' as const };
    }
    if (!verifyPassword(password, row.passwordHash)) {
      return { status: 'invalid' as const };
    }
    if (row.isActive !== 1) {
      return { status: 'inactive' as const };
    }

    const now = getJakartaNowISO();
    await db.update(users).set({ lastLoginAt: now, updatedAt: now }).where(eq(users.id, row.id));

    const authUser = await buildAuthUser(row);
    return { status: 'ok' as const, user: authUser };
  }, 'Gagal memverifikasi kredensial pengguna.');
}

export async function getOrCreateUserFromFirebase(params: {
  uid: string;
  email: string;
  displayName?: string | null;
}): Promise<
  | { status: 'ok'; user: AuthUser }
  | { status: 'inactive' }
  | { status: 'unauthorized'; email: string }
  | { status: 'policy_blocked'; message: string }
> {
  await ensureBaseSeeded();
  const cleanEmail = params.email.trim().toLowerCase();
  const now = getJakartaNowISO();
  const settings = await getSchoolSettingsMap();

  const policy = validateGoogleLoginPolicy({
    email: cleanEmail,
    googleLoginEnabled: settings.google_login_enabled,
    allowedDomains: settings.google_allowed_domains,
    allowedEmails: settings.google_allowed_emails,
  });

  if (!policy.allowed) {
    return { status: 'policy_blocked', message: policy.error || 'Login Google tidak diizinkan oleh Administrator.' };
  }

  return safeDbQuery(async () => {
    // 1. Lookup by Firebase UID
    const byUid = await db
      .select({
        id: users.id,
        uid: users.uid,
        username: users.username,
        fullName: users.fullName,
        email: users.email,
        nip: users.nip,
        position: users.position,
        roleId: users.roleId,
        roleCode: roles.code,
        roleName: roles.name,
        assignedClassIds: users.assignedClassIds,
        assignedSubjectIds: users.assignedSubjectIds,
        avatarPath: users.avatarPath,
        isActive: users.isActive,
      })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(eq(users.uid, params.uid))
      .limit(1);

    let row = byUid[0];

    // 2. If not linked by UID yet, match by registered email (prevents duplicate accounts)
    if (!row && cleanEmail) {
      const byEmail = await db
        .select({
          id: users.id,
          uid: users.uid,
          username: users.username,
          fullName: users.fullName,
          email: users.email,
          nip: users.nip,
          position: users.position,
          roleId: users.roleId,
          roleCode: roles.code,
          roleName: roles.name,
          assignedClassIds: users.assignedClassIds,
          assignedSubjectIds: users.assignedSubjectIds,
          avatarPath: users.avatarPath,
          isActive: users.isActive,
        })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .where(sql`lower(${users.email}) = ${cleanEmail}`)
        .limit(1);

      if (byEmail[0]) {
        row = byEmail[0];
        await db
          .update(users)
          .set({ uid: params.uid, lastLoginAt: now, updatedAt: now })
          .where(eq(users.id, row.id));
        row.uid = params.uid;
      }
    }

    // 3. If migrated admin row exists with uid IS NULL and matching or empty email, claim it on first Google login
    if (!row) {
      const unclaimedAdmin = await db
        .select({
          id: users.id,
          uid: users.uid,
          username: users.username,
          fullName: users.fullName,
          email: users.email,
          nip: users.nip,
          position: users.position,
          roleId: users.roleId,
          roleCode: roles.code,
          roleName: roles.name,
          assignedClassIds: users.assignedClassIds,
          assignedSubjectIds: users.assignedSubjectIds,
          avatarPath: users.avatarPath,
          isActive: users.isActive,
        })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .where(isNull(users.uid))
        .limit(1);

      const candidate = unclaimedAdmin[0];
      const candidateEmail = (candidate?.email || '').trim().toLowerCase();
      if (candidate && candidate.roleCode === 'admin' && (!candidateEmail || candidateEmail === cleanEmail)) {
        row = candidate;
        await db
          .update(users)
          .set({
            uid: params.uid,
            email: cleanEmail || row.email,
            lastLoginAt: now,
            updatedAt: now,
          })
          .where(eq(users.id, row.id));
        row.uid = params.uid;
        if (cleanEmail) row.email = cleanEmail;
      }
    }

    // 4. If no admin exists at all (brand new empty database), auto-provision first Google user as Admin safely
    if (!row) {
      const existingAdmins = await db
        .select({ id: users.id })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .where(eq(roles.code, 'admin'))
        .limit(1);

      if (existingAdmins.length === 0) {
        const [adminRole] = await db.select().from(roles).where(eq(roles.code, 'admin')).limit(1);
        if (!adminRole) {
          throw new Error('Role Administrator belum tersedia.');
        }
        const baseUsername = (cleanEmail.split('@')[0] || 'admin')
          .toLowerCase()
          .replace(/[^a-z0-9._-]/g, '')
          .slice(0, 24) || 'admin';

        await db
          .insert(users)
          .values({
            uid: params.uid,
            username: baseUsername,
            fullName: (params.displayName || '').trim() || 'Administrator Sekolah',
            email: cleanEmail,
            position: 'Administrator Sekolah',
            roleId: adminRole.id,
            assignedClassIds: '[]',
            isActive: 1,
            lastLoginAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: {
              email: cleanEmail,
              lastLoginAt: now,
              updatedAt: now,
            },
          });

        const [created] = await db
          .select({
            id: users.id,
            uid: users.uid,
            username: users.username,
            fullName: users.fullName,
            email: users.email,
            nip: users.nip,
            position: users.position,
            roleId: users.roleId,
            roleCode: roles.code,
            roleName: roles.name,
            assignedClassIds: users.assignedClassIds,
            assignedSubjectIds: users.assignedSubjectIds,
            avatarPath: users.avatarPath,
            isActive: users.isActive,
          })
          .from(users)
          .innerJoin(roles, eq(roles.id, users.roleId))
          .where(eq(users.uid, params.uid))
          .limit(1);

        row = created;
      }
    }

    if (!row) {
      return { status: 'unauthorized', email: params.email };
    }

    if (row.isActive !== 1) {
      return { status: 'inactive' };
    }

    await db.update(users).set({ lastLoginAt: now, updatedAt: now }).where(eq(users.id, row.id));

    return {
      status: 'ok',
      user: await buildAuthUser(row),
    };
  }, 'Gagal memverifikasi profil akun pengguna.');
}

export async function getSchoolSettingsMap(): Promise<Record<string, string>> {
  await ensureBaseSeeded();
  return safeDbQuery(async () => {
    const rows = await db
      .select({ settingKey: schoolSettings.settingKey, settingValue: schoolSettings.settingValue })
      .from(schoolSettings)
      .where(ne(schoolSettings.settingKey, 'internal_session_secret'));

    const map: Record<string, string> = { ...DEFAULT_SCHOOL_SETTINGS };
    for (const r of rows) {
      map[r.settingKey] = r.settingValue;
    }
    return map;
  }, 'Gagal memuat pengaturan sekolah.');
}

export async function logActivity(params: {
  user?: AuthUser | null;
  userName?: string;
  roleName?: string;
  action: string;
  module: string;
  entityType?: string;
  entityId?: string | number;
  details?: string;
  ipAddress?: string;
}): Promise<void> {
  try {
    await db.insert(activityLogs).values({
      userId: params.user?.id ?? null,
      userName: params.user?.fullName ?? params.userName ?? 'Sistem',
      roleName: params.user?.roleName ?? params.roleName ?? 'Sistem',
      action: params.action,
      module: params.module,
      entityType: params.entityType ?? null,
      entityId: params.entityId !== undefined ? String(params.entityId) : null,
      details: params.details ?? null,
      ipAddress: params.ipAddress ?? null,
      createdAt: getJakartaNowISO(),
    });
  } catch (err) {
    console.error('Activity log insert skipped:', err);
  }
}
