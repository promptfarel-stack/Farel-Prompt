import { Router } from 'express';
import { and, asc, count, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import { activityLogs, permissions, rolePermissions, roles, users } from '../../src/db/schema.ts';
import { getClientIp, logActivity, requireAuth, requirePermission } from '../middleware/auth.ts';
import { getJakartaNowISO, hashPassword } from '../utils/domain.ts';

export const userRouter = Router();

userRouter.get('/roles-permissions', requireAuth, requirePermission('users.manage'), async (_req, res) => {
  try {
    const data = await safeDbQuery(async () => {
      const roleList = await db
        .select({ id: roles.id, code: roles.code, name: roles.name, description: roles.description })
        .from(roles)
        .orderBy(asc(roles.id));
      const permList = await db
        .select({
          id: permissions.id,
          code: permissions.code,
          name: permissions.name,
          module: permissions.module,
          description: permissions.description,
        })
        .from(permissions)
        .orderBy(asc(permissions.module), asc(permissions.id));
      const rpList = await db
        .select({ role_id: rolePermissions.roleId, permission_id: rolePermissions.permissionId })
        .from(rolePermissions);
      return { roles: roleList, permissions: permList, rolePermissions: rpList };
    }, 'Gagal memuat daftar peran dan izin.');
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

userRouter.put('/roles/:roleId/permissions', requireAuth, requirePermission('users.manage'), async (req, res) => {
  try {
    const roleId = Number(req.params.roleId);
    const permissionIds: number[] = Array.isArray(req.body?.permission_ids)
      ? req.body.permission_ids.map(Number).filter(Number.isFinite)
      : [];

    const role = await safeDbQuery(async () => {
      const rows = await db
        .select({ code: roles.code, name: roles.name })
        .from(roles)
        .where(eq(roles.id, roleId))
        .limit(1);
      return rows[0];
    }, 'Gagal memeriksa peran.');

    if (!role) {
      res.status(404).json({ error: 'Role tidak ditemukan.' });
      return;
    }
    if (role.code === 'admin') {
      res.status(400).json({ error: 'Hak akses penuh Administrator tidak dapat dikurangi.' });
      return;
    }

    await safeDbQuery(async () => {
      await db.transaction(async (tx) => {
        await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId));
        if (permissionIds.length > 0) {
          await tx
            .insert(rolePermissions)
            .values(permissionIds.map((pid) => ({ roleId, permissionId: pid })))
            .onConflictDoNothing();
        }
      });
    }, 'Gagal menyimpan hak akses role.');

    await logActivity({
      user: req.authUser,
      action: `Mengatur izin role ${role.name}`,
      module: 'Manajemen Pengguna',
      entityType: 'role',
      entityId: roleId,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: `Izin untuk role ${role.name} berhasil disimpan.` });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

userRouter.get('/', requireAuth, requirePermission('users.manage'), async (_req, res) => {
  try {
    const list = await safeDbQuery(async () => {
      return db
        .select({
          id: users.id,
          username: users.username,
          full_name: users.fullName,
          email: users.email,
          nip: users.nip,
          position: users.position,
          role_id: users.roleId,
          role_code: roles.code,
          role_name: roles.name,
          assigned_class_ids: users.assignedClassIds,
          assigned_subject_ids: users.assignedSubjectIds,
          is_active: users.isActive,
          has_password: sql<boolean>`${users.passwordHash} IS NOT NULL`,
          last_login_at: users.lastLoginAt,
          created_at: users.createdAt,
        })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .orderBy(asc(users.id));
    }, 'Gagal memuat data pengguna.');

    res.json({
      users: list.map((u) => {
        let classIds: number[] = [];
        let subjectIds: number[] = [];
        try {
          classIds = JSON.parse(String(u.assigned_class_ids || '[]'));
        } catch {
          classIds = [];
        }
        try {
          subjectIds = JSON.parse(String(u.assigned_subject_ids || '[]'));
        } catch {
          subjectIds = [];
        }
        return {
          ...u,
          has_password: Boolean(u.has_password),
          assigned_class_ids: classIds,
          assigned_subject_ids: subjectIds,
        };
      }),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

userRouter.post('/', requireAuth, requirePermission('users.manage'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const username = String(b.username || '').trim().toLowerCase();
    const fullName = String(b.full_name || '').trim();
    const email = b.email ? String(b.email).trim().toLowerCase() : '';
    const password = String(b.password || '');
    const roleId = Number(b.role_id);

    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      res.status(400).json({ error: 'Username harus 3-30 karakter huruf kecil, angka, titik, atau strip.' });
      return;
    }
    if (!fullName) {
      res.status(400).json({ error: 'Nama lengkap wajib diisi.' });
      return;
    }
    if (password && password.length < 8) {
      res.status(400).json({ error: 'Kata sandi minimal 8 karakter.' });
      return;
    }
    if (!email && password.length < 8) {
      res.status(400).json({
        error: 'Isi Email Google atau kata sandi (minimal 8 karakter) agar pengguna dapat masuk ke aplikasi.',
      });
      return;
    }

    const dup = await safeDbQuery(async () => {
      return db
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.username}) = ${username}`)
        .limit(1);
    }, 'Gagal memeriksa username.');
    if (dup.length > 0) {
      res.status(409).json({ error: `Username "${username}" sudah digunakan.` });
      return;
    }

    if (email) {
      const dupEmail = await safeDbQuery(async () => {
        return db
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.email}) = ${email}`)
          .limit(1);
      }, 'Gagal memeriksa email.');
      if (dupEmail.length > 0) {
        res.status(409).json({
          error: `Email "${email}" sudah terdaftar pada akun lain. Sistem tidak mengizinkan akun ganda.`,
        });
        return;
      }
    }

    const now = getJakartaNowISO();
    const assignedClasses = JSON.stringify(
      Array.isArray(b.assigned_class_ids) ? b.assigned_class_ids.map(Number).filter(Number.isFinite) : [],
    );
    const assignedSubjects = JSON.stringify(
      Array.isArray(b.assigned_subject_ids) ? b.assigned_subject_ids.map(Number).filter(Number.isFinite) : [],
    );

    const created = await safeDbQuery(async () => {
      const [inserted] = await db
        .insert(users)
        .values({
          username,
          fullName,
          email: email || null,
          nip: b.nip ? String(b.nip).trim() : null,
          position: b.position ? String(b.position).trim() : null,
          passwordHash: password.length >= 8 ? hashPassword(password) : null,
          roleId,
          assignedClassIds: assignedClasses,
          assignedSubjectIds: assignedSubjects,
          isActive: 1,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: users.id });
      return inserted;
    }, 'Gagal membuat akun pengguna.');

    await logActivity({
      user: req.authUser,
      action: `Membuat akun pengguna "${username}"`,
      module: 'Manajemen Pengguna',
      entityType: 'user',
      entityId: created.id,
      details: `${fullName}${email ? ` (${email})` : ''}`,
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ id: created.id, message: 'Akun pengguna berhasil dibuat.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

userRouter.put('/:id', requireAuth, requirePermission('users.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await safeDbQuery(async () => {
      const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari akun pengguna.');
    if (!existing) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }

    const b = req.body ?? {};
    const fullName = String(b.full_name ?? existing.fullName).trim();
    const roleId = b.role_id ? Number(b.role_id) : existing.roleId;
    const isActive = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.isActive;
    const nextEmail =
      b.email !== undefined ? String(b.email || '').trim().toLowerCase() || null : existing.email;
    const assignedClasses =
      b.assigned_class_ids !== undefined
        ? JSON.stringify(
            Array.isArray(b.assigned_class_ids) ? b.assigned_class_ids.map(Number).filter(Number.isFinite) : [],
          )
        : String(existing.assignedClassIds || '[]');
    const assignedSubjects =
      b.assigned_subject_ids !== undefined
        ? JSON.stringify(
            Array.isArray(b.assigned_subject_ids) ? b.assigned_subject_ids.map(Number).filter(Number.isFinite) : [],
          )
        : String(existing.assignedSubjectIds || '[]');

    if (id === req.authUser!.id && isActive === 0) {
      res.status(400).json({ error: 'Anda tidak dapat menonaktifkan akun Anda sendiri.' });
      return;
    }

    if (nextEmail) {
      const dupEmail = await safeDbQuery(async () => {
        return db
          .select({ id: users.id })
          .from(users)
          .where(and(sql`lower(${users.email}) = ${nextEmail}`, ne(users.id, id)))
          .limit(1);
      }, 'Gagal memeriksa duplikasi email.');
      if (dupEmail.length > 0) {
        res.status(409).json({
          error: `Email "${nextEmail}" sudah digunakan oleh akun lain. Gunakan email unik agar tidak terjadi akun ganda.`,
        });
        return;
      }
    }

    await safeDbQuery(async () => {
      await db
        .update(users)
        .set({
          fullName,
          email: nextEmail,
          nip: b.nip !== undefined ? String(b.nip || '').trim() || null : existing.nip,
          position: b.position !== undefined ? String(b.position || '').trim() || null : existing.position,
          roleId,
          assignedClassIds: assignedClasses,
          assignedSubjectIds: assignedSubjects,
          isActive,
          updatedAt: getJakartaNowISO(),
        })
        .where(eq(users.id, id));
    }, 'Gagal memperbarui akun pengguna.');

    await logActivity({
      user: req.authUser,
      action: `Memperbarui akun "${existing.username}"`,
      module: 'Manajemen Pengguna',
      entityType: 'user',
      entityId: id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: 'Data pengguna berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

userRouter.post('/:id/reset-password', requireAuth, requirePermission('users.manage'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const newPassword = String(req.body?.new_password || '');
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'Kata sandi baru minimal 8 karakter.' });
      return;
    }
    const existing = await safeDbQuery(async () => {
      const rows = await db.select({ username: users.username }).from(users).where(eq(users.id, id)).limit(1);
      return rows[0];
    }, 'Gagal mencari pengguna.');
    if (!existing) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    await safeDbQuery(async () => {
      await db
        .update(users)
        .set({ passwordHash: hashPassword(newPassword), updatedAt: getJakartaNowISO() })
        .where(eq(users.id, id));
    }, 'Gagal memperbarui kata sandi.');

    await logActivity({
      user: req.authUser,
      action: `Mereset kata sandi akun "${existing.username}"`,
      module: 'Manajemen Pengguna',
      entityType: 'user',
      entityId: id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true, message: 'Kata sandi berhasil diperbarui.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

userRouter.get('/activity-logs', requireAuth, requirePermission('logs.view'), async (req, res) => {
  try {
    const moduleFilter = String(req.query.module || '').trim();
    const q = String(req.query.q || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
    const offset = (page - 1) * limit;

    const conditions = [];
    if (moduleFilter) conditions.push(eq(activityLogs.module, moduleFilter));
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(ilike(activityLogs.userName, pat), ilike(activityLogs.action, pat), ilike(activityLogs.details, pat)),
      );
    }
    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

    const data = await safeDbQuery(async () => {
      const [{ value: total }] = await db
        .select({ value: count() })
        .from(activityLogs)
        .where(whereExpr);

      const items = await db
        .select({
          id: activityLogs.id,
          user_id: activityLogs.userId,
          user_name: activityLogs.userName,
          role_name: activityLogs.roleName,
          action: activityLogs.action,
          module: activityLogs.module,
          entity_type: activityLogs.entityType,
          entity_id: activityLogs.entityId,
          details: activityLogs.details,
          ip_address: activityLogs.ipAddress,
          created_at: activityLogs.createdAt,
        })
        .from(activityLogs)
        .where(whereExpr)
        .orderBy(desc(activityLogs.id))
        .limit(limit)
        .offset(offset);

      return {
        items,
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      };
    }, 'Gagal memuat riwayat aktivitas.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
