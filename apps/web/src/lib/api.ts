import type { AssistanceType, UserRole } from '@gastro-qr/shared';

export interface AssistanceAlertItem {
  id: string;
  tableNumber: string;
  zone?: string;
  type: string;
  alias: string;
  createdAt: string;
}

export const ASSISTANCE_TYPE_LABELS: Record<AssistanceType, string> = {
  CALL_WAITER: 'Llama al mesero',
  CUTLERY_NAPKINS: 'Solicita cubiertos / servilletas',
  CLEAN_TABLE: 'Solicita recoger platos',
};

export function formatAssistanceLabel(type: string): string {
  return ASSISTANCE_TYPE_LABELS[type as AssistanceType] ?? type;
}

export function getApiUrl(): string {
  // En navegador usamos rutas relativas (/api/...) para que Next.js haga proxy mismo-origen al backend
  if (typeof window !== 'undefined') {
    return '';
  }
  return process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:4000';
}

export function getWsUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:4000';
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1' && envUrl.includes('localhost')) {
      if (host.endsWith('.devtunnels.ms') && host.includes('-3000.')) {
        return `${window.location.protocol}//${host.replace('-3000.', '-4000.')}`;
      }
      return `${window.location.protocol}//${host}:4000`;
    }
  }
  return envUrl;
}

export const DEFAULT_RESTAURANT_ID = 'rest_brasa_dorada';
export const DEFAULT_BRANCH_ID = 'branch_zona_g';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public details?: unknown,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  path: string,
  options?: RequestInit & {
    staffToken?: string | null;
    guestToken?: string | null;
    receiptToken?: string | null;
  },
): Promise<T> {
  const headers = new Headers(options?.headers);
  if (!headers.has('Content-Type') && options?.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (options?.staffToken) {
    headers.set('Authorization', `Bearer ${options.staffToken}`);
  }
  if (options?.guestToken) {
    headers.set('x-guest-session', options.guestToken);
  }
  if (options?.receiptToken) {
    headers.set('x-receipt-token', options.receiptToken);
  }

  const res = await fetch(`${getApiUrl()}${path}`, {
    ...options,
    headers,
    cache: 'no-store',
  });

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }

  if (!res.ok) {
    const zodFieldMsgs =
      typeof json === 'object' && json?.fieldErrors
        ? Object.entries(json.fieldErrors as Record<string, string[] | undefined>)
            .flatMap(([k, arr]) => (Array.isArray(arr) ? arr.map((m) => `${k}: ${m}`) : []))
            .filter(Boolean)
        : [];
    const zodFormMsgs =
      typeof json === 'object' && Array.isArray(json?.formErrors)
        ? (json.formErrors as string[]).filter(Boolean)
        : [];
    const msg =
      (typeof json === 'object' && json?.message
        ? Array.isArray(json.message)
          ? json.message.join(', ')
          : String(json.message)
        : zodFieldMsgs.length > 0 || zodFormMsgs.length > 0
          ? [...zodFormMsgs, ...zodFieldMsgs].join(', ')
          : null) || `Error HTTP ${res.status}`;
    if (res.status === 401 && options?.staffToken && typeof window !== 'undefined') {
      saveStoredStaffAuth(null);
      window.dispatchEvent(new CustomEvent('gastro:staff-unauthorized', { detail: msg }));
    }
    throw new ApiError(msg, res.status, json);
  }

  return json as T;
}

export interface StaffUser {
  id: string;
  restaurantId: string;
  branchId: string;
  role: UserRole;
  name: string;
  email: string;
}

export function isJwtExpired(token: string): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(base64)) as { exp?: number };
    if (typeof json.exp === 'number' && json.exp * 1000 <= Date.now()) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function getStoredStaffAuth(): { token: string; user: StaffUser } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('gastro_staff_auth');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token: string; user: StaffUser };
    if (!parsed?.token || isJwtExpired(parsed.token)) {
      window.localStorage.removeItem('gastro_staff_auth');
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredStaffAuth(auth: { token: string; user: StaffUser } | null) {
  if (typeof window === 'undefined') return;
  if (!auth) {
    window.localStorage.removeItem('gastro_staff_auth');
  } else {
    window.localStorage.setItem('gastro_staff_auth', JSON.stringify(auth));
  }
}

export function getStoredGuestAuth(codeToken: string): {
  guestToken: string;
  receiptToken?: string;
  sessionId: string;
  alias: string;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`gastro_guest_${codeToken}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveStoredGuestAuth(
  codeToken: string,
  data: { guestToken: string; receiptToken?: string; sessionId: string; alias: string } | null,
) {
  if (typeof window === 'undefined') return;
  if (!data) {
    window.localStorage.removeItem(`gastro_guest_${codeToken}`);
  } else {
    window.localStorage.setItem(`gastro_guest_${codeToken}`, JSON.stringify(data));
  }
}
