import React, { useCallback, useEffect, useState } from 'react';
import { Edit3, Eye, EyeOff, KeyRound, Shield, UserPlus, X } from 'lucide-react';
import { apiFetch } from '../api/client';
import type { AuthUser, SchoolClass, SubjectItem } from '../types';

interface UserRow {
  id: number;
  username: string;
  full_name: string;
  email: string | null;
  nip: string | null;
  position: string | null;
  role_id: number;
  role_code: string;
  role_name: string;
  assigned_class_ids: number[];
  assigned_subject_ids?: number[];
  is_active: number;
  has_password?: boolean;
  last_login_at: string | null;
}

interface Role {
  id: number;
  code: string;
  name: string;
  description: string;
}

interface Permission {
  id: number;
  code: string;
  name: string;
  module: string;
}

interface UsersViewProps {
  currentUser: AuthUser;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}

export const UsersView: React.FC<UsersViewProps> = ({ currentUser, notify }) => {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [rolePermMap, setRolePermMap] = useState<Record<number, number[]>>({});
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'users' | 'permissions'>('users');

  const [showUserModal, setShowUserModal] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [form, setForm] = useState({
    username: '',
    full_name: '',
    email: '',
    password: '',
    nip: '',
    position: '',
    role_id: '',
    is_active: true,
    assigned_class_ids: [] as number[],
    assigned_subject_ids: [] as number[],
  });

  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetting, setResetting] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, rpRes, clsRes, subRes] = await Promise.all([
        apiFetch<{ users: UserRow[] }>('/api/users'),
        apiFetch<{
          roles: Role[];
          permissions: Permission[];
          rolePermissions: Array<{ role_id: number; permission_id: number }>;
        }>('/api/users/roles-permissions'),
        apiFetch<{ classes: SchoolClass[] }>('/api/students/classes'),
        apiFetch<{ items: SubjectItem[] }>('/api/master/subjects').catch(() => ({ items: [] })),
      ]);
      setUsers(uRes.users);
      setRoles(rpRes.roles);
      setPermissions(rpRes.permissions);
      setClasses(clsRes.classes);
      setSubjects(subRes.items || []);

      const map: Record<number, number[]> = {};
      for (const r of rpRes.roles) map[r.id] = [];
      for (const rp of rpRes.rolePermissions) {
        if (!map[rp.role_id]) map[rp.role_id] = [];
        map[rp.role_id].push(rp.permission_id);
      }
      setRolePermMap(map);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openCreate = () => {
    setEditing(null);
    setShowCreatePassword(false);
    const defaultRole = roles.find((r) => r.code === 'guru') ?? roles[0];
    setForm({
      username: '',
      full_name: '',
      email: '',
      password: '',
      nip: '',
      position: '',
      role_id: defaultRole ? String(defaultRole.id) : '',
      is_active: true,
      assigned_class_ids: [],
      assigned_subject_ids: [],
    });
    setShowUserModal(true);
  };

  const openEdit = (u: UserRow) => {
    setEditing(u);
    setForm({
      username: u.username,
      full_name: u.full_name,
      email: u.email || '',
      password: '',
      nip: u.nip || '',
      position: u.position || '',
      role_id: String(u.role_id),
      is_active: u.is_active === 1,
      assigned_class_ids: u.assigned_class_ids || [],
      assigned_subject_ids: u.assigned_subject_ids || [],
    });
    setShowUserModal(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editing) {
        await apiFetch(`/api/users/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            full_name: form.full_name,
            email: form.email,
            nip: form.nip,
            position: form.position,
            role_id: Number(form.role_id),
            is_active: form.is_active,
            assigned_class_ids: form.assigned_class_ids,
            assigned_subject_ids: form.assigned_subject_ids,
          }),
        });
        notify('success', 'Data pengguna berhasil diperbarui.');
      } else {
        await apiFetch('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            ...form,
            role_id: Number(form.role_id),
          }),
        });
        notify('success', 'Akun pengguna baru berhasil dibuat.');
      }
      setShowUserModal(false);
      loadAll();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetting(true);
    try {
      const res = await apiFetch<{ message: string }>(`/api/users/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ new_password: resetPasswordVal }),
      });
      notify('success', res.message);
      setResetTarget(null);
      setResetPasswordVal('');
      loadAll();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setResetting(false);
    }
  };

  const toggleRolePermission = (roleId: number, permId: number) => {
    setRolePermMap((prev) => {
      const cur = prev[roleId] || [];
      const next = cur.includes(permId) ? cur.filter((id) => id !== permId) : [...cur, permId];
      return { ...prev, [roleId]: next };
    });
  };

  const saveRolePermissions = async (role: Role) => {
    try {
      await apiFetch(`/api/users/roles/${role.id}/permissions`, {
        method: 'PUT',
        body: JSON.stringify({ permission_ids: rolePermMap[role.id] || [] }),
      });
      notify('success', `Hak akses role ${role.name} berhasil disimpan.`);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const classMap = new Map(classes.map((c) => [c.id, c.name]));
  const subjectMap = new Map(subjects.map((s) => [s.id, s.name]));
  const selectedRoleCode = roles.find((r) => String(r.id) === form.role_id)?.code;

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Manajemen Pengguna &amp; Hak Akses</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Kelola akun Administrator, Kepala Sekolah, Guru Kelas, Guru Mapel, dan Staf beserta kata sandi, email Google, kelas/mapel tugas, serta izin peran.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg flex items-center gap-1.5 cursor-pointer"
        >
          <UserPlus className="w-4 h-4" />
          Tambah Pengguna
        </button>
      </div>

      <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
        <button
          type="button"
          onClick={() => setTab('users')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
            tab === 'users' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Daftar Akun Pengguna
        </button>
        <button
          type="button"
          onClick={() => setTab('permissions')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
            tab === 'permissions' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Matriks Hak Akses Role
        </button>
      </div>

      {tab === 'users' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Memuat data pengguna...</div>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Nama, Username &amp; Email</th>
                  <th className="py-3 px-4">Role, Jabatan &amp; Kelas / Mapel</th>
                  <th className="py-3 px-4">Metode Login</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Login Terakhir</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => {
                  const classNames = (u.assigned_class_ids || [])
                    .map((cid) => classMap.get(cid))
                    .filter(Boolean);
                  const subjectNames = (u.assigned_subject_ids || [])
                    .map((sid) => subjectMap.get(sid))
                    .filter(Boolean);
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{u.full_name}</div>
                        <div className="text-xs font-mono text-slate-500">
                          @{u.username} {u.email ? `· ${u.email}` : ''} {u.nip ? `· NIP ${u.nip}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="font-semibold text-[#0B4EA2]">{u.role_name}</div>
                        <div className="text-slate-500">{u.position || '-'}</div>
                        {(u.role_code === 'guru' || u.role_code === 'guru_mapel') && (
                          <div className="text-[11px] font-medium text-slate-700 mt-0.5">
                            {classNames.length > 0
                              ? `${u.role_code === 'guru_mapel' ? 'Kelas Ajar' : 'Wali Kelas'}: ${classNames.join(', ')}`
                              : 'Belum ditugaskan ke kelas'}
                          </div>
                        )}
                        {(u.role_code === 'guru_mapel' || subjectNames.length > 0) && (
                          <div className="text-[11px] text-[#007D99] font-medium mt-0.5">
                            Mapel: {subjectNames.length > 0 ? subjectNames.join(', ') : 'Belum dipilih'}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="flex flex-wrap gap-1">
                          {u.has_password && (
                            <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-medium">
                              Kata Sandi
                            </span>
                          )}
                          {u.email && (
                            <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#0B4EA2] font-medium">
                              Google
                            </span>
                          )}
                          {!u.has_password && !u.email && (
                            <span className="text-slate-400">Belum diatur</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-semibold">
                        {u.is_active === 1 ? (
                          <span className="text-emerald-700">Aktif</span>
                        ) : (
                          <span className="text-red-600">Nonaktif</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-slate-500">
                        {u.last_login_at || 'Belum pernah login'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            title={`Atur atau reset kata sandi ${u.full_name}`}
                            aria-label={`Atur kata sandi ${u.full_name}`}
                            onClick={() => {
                              setResetTarget(u);
                              setResetPasswordVal('');
                              setShowResetPassword(false);
                            }}
                            className="p-1.5 text-slate-600 hover:text-amber-600 rounded cursor-pointer"
                          >
                            <KeyRound className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            title={`Edit akun ${u.full_name}`}
                            aria-label={`Edit akun ${u.full_name}`}
                            onClick={() => openEdit(u)}
                            className="p-1.5 text-slate-600 hover:text-[#0B4EA2] rounded cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {roles
            .filter((r) => r.code !== 'admin')
            .map((role) => (
              <div key={role.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-bold text-slate-900 flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[#0B4EA2]" />
                      {role.name}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">{role.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => saveRolePermissions(role)}
                    className="px-3 py-1.5 text-xs font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer"
                  >
                    Simpan Izin
                  </button>
                </div>

                <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto text-xs">
                  {permissions.map((p) => (
                    <label key={p.id} className="flex items-center justify-between py-2 cursor-pointer">
                      <div>
                        <span className="font-semibold text-slate-800">{p.name}</span>
                        <span className="text-slate-400 ml-1.5">({p.module})</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={(rolePermMap[role.id] || []).includes(p.id)}
                        onChange={() => toggleRolePermission(role.id, p.id)}
                      />
                    </label>
                  ))}
                </div>
              </div>
            ))}
        </div>
      )}

      {/* User Create / Edit Modal */}
      {showUserModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                {editing ? `Edit Akun (${editing.username})` : 'Tambah Pengguna Baru'}
              </h2>
              <button
                type="button"
                aria-label="Tutup modal pengguna"
                onClick={() => setShowUserModal(false)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveUser} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Username *</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editing)}
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    placeholder="contoh: ibu.rury"
                    className="w-full px-3 py-2 text-sm border rounded-lg font-mono disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Role / Peran *</label>
                  <select
                    value={form.role_id}
                    onChange={(e) => setForm({ ...form, role_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border rounded-lg bg-white"
                  >
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Lengkap *</label>
                  <input
                    type="text"
                    required
                    value={form.full_name}
                    onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                    className="w-full px-3 py-2 text-sm border rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email Google (Opsional jika kata sandi diisi)
                  </label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="contoh: ibu.rury@belajar.id"
                    className="w-full px-3 py-2 text-sm border rounded-lg"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Menghubungkan akun ini ke tombol &ldquo;Masuk dengan Google&rdquo; tanpa membuat akun ganda.
                  </p>
                </div>

                {!editing && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Kata Sandi Login (Minimal 8 karakter)
                    </label>
                    <div className="relative">
                      <input
                        type={showCreatePassword ? 'text' : 'password'}
                        minLength={8}
                        value={form.password}
                        onChange={(e) => setForm({ ...form, password: e.target.value })}
                        placeholder="Isi jika pengguna akan login dengan Username & Kata Sandi"
                        className="w-full px-3 pr-10 py-2 text-sm border rounded-lg"
                      />
                      <button
                        type="button"
                        aria-label={showCreatePassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                        onClick={() => setShowCreatePassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 cursor-pointer"
                      >
                        {showCreatePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">NIP (Opsional)</label>
                  <input
                    type="text"
                    value={form.nip}
                    onChange={(e) => setForm({ ...form, nip: e.target.value })}
                    className="w-full px-3 py-2 text-sm border rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Jabatan</label>
                  <input
                    type="text"
                    value={form.position}
                    onChange={(e) => setForm({ ...form, position: e.target.value })}
                    placeholder={selectedRoleCode === 'guru' ? 'mis. Wali Kelas 5A' : ''}
                    className="w-full px-3 py-2 text-sm border rounded-lg"
                  />
                </div>
                {editing && (
                  <div className="sm:col-span-2 flex items-center pt-1">
                    <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={editing.id === currentUser.id}
                        checked={form.is_active}
                        onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                      />
                      Akun Aktif
                    </label>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {selectedRoleCode === 'guru'
                    ? 'Kelas yang Menjadi Tanggung Jawab Guru * (Guru hanya dapat mengakses absensi kelas ini)'
                    : selectedRoleCode === 'guru_mapel'
                      ? 'Kelas Mengajar Guru Mapel (dapat memilih banyak kelas)'
                      : 'Penugasan Kelas (khusus akun Guru)'}
                </label>
                <div className="flex flex-wrap gap-2 p-2.5 border border-slate-200 rounded-lg max-h-32 overflow-y-auto">
                  {classes.map((c) => (
                    <label key={c.id} className="flex items-center gap-1.5 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.assigned_class_ids.includes(c.id)}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            assigned_class_ids: e.target.checked
                              ? [...prev.assigned_class_ids, c.id]
                              : prev.assigned_class_ids.filter((id) => id !== c.id),
                          }))
                        }
                      />
                      Kelas {c.name}
                    </label>
                  ))}
                </div>
              </div>

              {subjects.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {selectedRoleCode === 'guru_mapel'
                      ? 'Mata Pelajaran yang Diampu * (khusus Guru Mapel)'
                      : 'Penugasan Mata Pelajaran (Opsional)'}
                  </label>
                  <div className="flex flex-wrap gap-2 p-2.5 border border-slate-200 rounded-lg max-h-28 overflow-y-auto">
                    {subjects.map((sub) => (
                      <label key={sub.id} className="flex items-center gap-1.5 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.assigned_subject_ids.includes(sub.id)}
                          onChange={(e) =>
                            setForm((prev) => ({
                              ...prev,
                              assigned_subject_ids: e.target.checked
                                ? [...prev.assigned_subject_ids, sub.id]
                                : prev.assigned_subject_ids.filter((id) => id !== sub.id),
                            }))
                          }
                        />
                        {sub.name}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowUserModal(false)} className="px-4 py-2 text-sm border rounded-lg cursor-pointer">Batal</button>
                <button type="submit" className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer">Simpan Akun</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                Atur / Reset Kata Sandi
              </h2>
              <button
                type="button"
                aria-label="Tutup modal reset kata sandi"
                onClick={() => setResetTarget(null)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Tetapkan kata sandi baru untuk <strong>{resetTarget.full_name}</strong> (@{resetTarget.username}).
            </p>
            <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Kata Sandi Baru (minimal 8 karakter) *
                </label>
                <div className="relative">
                  <input
                    type={showResetPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={resetPasswordVal}
                    onChange={(e) => setResetPasswordVal(e.target.value)}
                    placeholder="Masukkan kata sandi baru"
                    className="w-full px-3 pr-10 py-2 text-sm border rounded-lg"
                  />
                  <button
                    type="button"
                    aria-label={showResetPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                    onClick={() => setShowResetPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 cursor-pointer"
                  >
                    {showResetPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="px-4 py-2 text-sm border rounded-lg cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={resetting}
                  className="px-4 py-2 text-sm font-semibold bg-[#0B4EA2] text-white rounded-lg cursor-pointer disabled:opacity-60"
                >
                  {resetting ? 'Menyimpan...' : 'Simpan Kata Sandi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

