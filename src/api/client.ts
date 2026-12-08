import { auth } from '../lib/firebase';

let inMemoryToken = '';

export function setAuthToken(token: string): void {
  inMemoryToken = token;
}

export function getAuthToken(): string {
  return inMemoryToken;
}

async function getValidAuthToken(): Promise<string> {
  if (inMemoryToken.startsWith('sddk1.')) {
    return inMemoryToken;
  }
  if (auth.currentUser) {
    try {
      const fresh = await auth.currentUser.getIdToken();
      inMemoryToken = fresh;
      return fresh;
    } catch {
      // fallback to inMemoryToken
    }
  }
  return inMemoryToken;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const token = await getValidAuthToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!response.ok) {
    let errMsg = `Permintaan gagal (${response.status})`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) errMsg = data.error;
    } catch {
      // ignore non-json error
    }
    throw new Error(errMsg);
  }

  return (await response.json()) as T;
}

export async function downloadFileAuthenticated(url: string, fallbackName: string): Promise<void> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const token = await getValidAuthToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(url, { headers, credentials: 'include' });
  if (!res.ok) {
    let msg = 'Gagal mengunduh berkas.';
    try {
      const d = (await res.json()) as { error?: string };
      if (d.error) msg = d.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') || '';
  const match = /filename="?([^"]+)"?/i.exec(cd);
  const filename = match?.[1] || fallbackName;

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function fetchPreviewBlobUrl(url: string): Promise<string> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const token = await getValidAuthToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(url, { headers, credentials: 'include' });
  if (!res.ok) {
    throw new Error('Gagal memuat pratinjau dokumen.');
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export function formatDateId(isoDate: string | null | undefined): string {
  if (!isoDate) return '-';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return isoDate;
  const months = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];
  const m = Number(match[2]);
  if (m < 1 || m > 12) return isoDate;
  return `${Number(match[3])} ${months[m - 1]} ${match[1]}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
