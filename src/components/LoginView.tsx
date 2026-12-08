import React, { useEffect, useState } from 'react';
import { signInWithPopup, signOut } from 'firebase/auth';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, User } from 'lucide-react';
import { apiFetch, setAuthToken } from '../api/client';
import { auth, googleAuthProvider } from '../lib/firebase';
import type { AuthUser, SchoolSettings } from '../types';

interface LoginViewProps {
  schoolInfo: {
    school_name: string;
    npsn: string;
    jenjang: string;
    status_sekolah: string;
    logo_path: string;
  };
  googleLoginEnabled?: boolean;
  initialError?: string;
  onAuthenticated: (user: AuthUser, settings?: SchoolSettings | null) => void;
}

function mapFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Jendela login Google ditutup sebelum selesai. Silakan coba lagi.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Browser memblokir jendela login Google. Izinkan pop-up untuk situs ini lalu coba lagi.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Koneksi internet bermasalah. Periksa jaringan Anda lalu coba lagi.';
  }
  return (err as Error)?.message || 'Gagal masuk dengan akun Google.';
}

export const LoginView: React.FC<LoginViewProps> = ({
  schoolInfo,
  googleLoginEnabled = true,
  initialError = '',
  onAuthenticated,
}) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loadingPassword, setLoadingPassword] = useState(false);
  const [loadingGoogle, setLoadingGoogle] = useState(false);
  const [error, setError] = useState(initialError);

  const [showForgot, setShowForgot] = useState(false);
  const [forgotId, setForgotId] = useState('');
  const [forgotMessage, setForgotMessage] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);

  useEffect(() => {
    if (initialError) {
      setError(initialError);
    }
  }, [initialError]);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoadingPassword(true);
    try {
      const res = await apiFetch<{
        token: string;
        user: AuthUser;
        settings?: SchoolSettings | null;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.settings);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingPassword(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotMessage('');
    setError('');
    setForgotLoading(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ identifier: forgotId }),
      });
      setForgotMessage(res.message);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setForgotLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError('');
    setLoadingGoogle(true);
    try {
      const credential = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await credential.user.getIdToken();
      setAuthToken(idToken);

      try {
        const res = await apiFetch<{ user: AuthUser; settings?: SchoolSettings | null }>('/api/auth/session-verify', {
          method: 'POST',
        });
        onAuthenticated(res.user, res.settings);
      } catch (verifyErr) {
        await signOut(auth).catch(() => {});
        setAuthToken('');
        setError((verifyErr as Error).message);
      }
    } catch (err) {
      setError(mapFirebaseAuthError(err));
    } finally {
      setLoadingGoogle(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col justify-center items-center px-4 py-8">
      <div className="w-full max-w-[940px] bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden grid grid-cols-1 md:grid-cols-12">
        {/* Left Official School Identity Panel */}
        <div className="md:col-span-5 bg-[#0B4EA2] text-white p-8 flex flex-col justify-between">
          <div>
            <div className="bg-white/95 rounded-xl p-3 w-24 h-24 flex items-center justify-center shadow-sm mb-6">
              <img
                src="/api/school-asset/logo_path"
                alt={`Logo Resmi ${schoolInfo.school_name}`}
                className="w-20 h-20 object-contain"
              />
            </div>

            <p className="text-xs font-medium tracking-wider uppercase text-sky-200 mb-2">
              Sistem Informasi Administrasi Sekolah
            </p>
            <h1 className="text-2xl font-bold leading-snug text-white">
              {schoolInfo.school_name}
            </h1>
            <div className="mt-4 pt-4 border-t border-white/15 space-y-1.5 text-sm text-sky-100 font-mono tabular-nums">
              <div>NPSN : {schoolInfo.npsn}</div>
              <div>
                Jenjang : {schoolInfo.jenjang} · Status : {schoolInfo.status_sekolah}
              </div>
            </div>
          </div>

          <div className="mt-8 pt-6 border-t border-white/15 text-xs text-sky-100/90 leading-relaxed">
            Platform terpadu pengelolaan arsip digital, surat resmi A4/F4, data siswa, serta absensi kelas dan laporan siap cetak.
          </div>
        </div>

        {/* Right Sign-In Panel */}
        <div className="md:col-span-7 p-8 sm:p-10 flex flex-col justify-center">
          <div className="mb-5">
            <h2 className="text-xl font-bold text-slate-900">Masuk ke Aplikasi Sekolah</h2>
            <p className="text-sm text-slate-500 mt-1 leading-relaxed">
              Masuk menggunakan akun Administrator, Guru, atau Staf yang telah terdaftar.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-4 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          {showForgot ? (
            <form onSubmit={handleForgotSubmit} className="space-y-4">
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <KeyRound className="w-4 h-4 text-[#0B4EA2]" />
                  Permintaan Reset Kata Sandi
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Masukkan username atau email sekolah Anda. Sistem akan mencatat permintaan agar Administrator dapat mereset kata sandi Anda.
                </p>
                <div>
                  <label htmlFor="forgot-identifier" className="block text-xs font-semibold text-slate-700 mb-1">
                    Username atau Email Terdaftar
                  </label>
                  <input
                    id="forgot-identifier"
                    type="text"
                    required
                    value={forgotId}
                    onChange={(e) => setForgotId(e.target.value)}
                    placeholder="contoh: ibu.rury atau guru@sekolah.sch.id"
                    className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25"
                  />
                </div>
                {forgotMessage && (
                  <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                    {forgotMessage}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowForgot(false);
                      setForgotMessage('');
                    }}
                    className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    ← Kembali ke Login
                  </button>
                  <button
                    type="submit"
                    disabled={forgotLoading}
                    className="px-4 py-2 text-xs font-semibold bg-[#0B4EA2] hover:bg-[#083D82] text-white rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {forgotLoading ? 'Mengirim...' : 'Kirim Permintaan Reset'}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <>
              <form onSubmit={handlePasswordLogin} className="space-y-4">
                <div>
                  <label htmlFor="login-username" className="block text-xs font-semibold text-slate-700 mb-1">
                    Username atau Email
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Masukkan username atau email"
                      className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700">
                      Kata Sandi
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowForgot(true)}
                      className="text-xs font-medium text-[#0B4EA2] hover:underline cursor-pointer"
                    >
                      Lupa kata sandi?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Masukkan kata sandi"
                      className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-700 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loadingPassword || loadingGoogle}
                  className="w-full py-2.5 px-5 bg-[#0B4EA2] hover:bg-[#083D82] disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  {loadingPassword ? 'Memeriksa Kredensial...' : 'Masuk dengan Username & Kata Sandi'}
                </button>
              </form>

              {googleLoginEnabled ? (
                <>
                  <div className="relative my-5 flex items-center">
                    <div className="flex-grow border-t border-slate-200" />
                    <span className="px-3 text-[11px] font-medium text-slate-400 uppercase tracking-wider">
                      atau
                    </span>
                    <div className="flex-grow border-t border-slate-200" />
                  </div>

                  <button
                    type="button"
                    disabled={loadingGoogle || loadingPassword}
                    onClick={handleGoogleLogin}
                    className="w-full py-2.5 px-5 bg-white hover:bg-slate-50 disabled:opacity-60 border border-slate-300 shadow-sm text-slate-800 text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-3 cursor-pointer"
                  >
                    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                      />
                    </svg>
                    <span>{loadingGoogle ? 'Memverifikasi Akun Google...' : 'Masuk dengan Google'}</span>
                  </button>
                </>
              ) : (
                <div className="mt-4 px-3 py-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 text-center">
                  Login akun Google saat ini dinonaktifkan oleh Administrator.
                </div>
              )}
            </>
          )}

          <div className="mt-5 p-3.5 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-2.5 text-xs text-slate-600 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-[#0B4EA2] shrink-0 mt-0.5" />
            <div>
              Seluruh data siswa, absensi, arsip dokumen, dan surat sekolah tersimpan permanen di server database sekolah dan hanya dapat diakses oleh akun terdaftar.
            </div>
          </div>
        </div>
      </div>

      <p className="mt-6 text-xs text-slate-500 text-center">
        © {new Date().getFullYear()} {schoolInfo.school_name} · NPSN {schoolInfo.npsn}
      </p>
    </div>
  );
};

