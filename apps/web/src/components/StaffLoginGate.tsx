'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChefHat, CreditCard, Flame, Utensils } from 'lucide-react';
import type { UserRole } from '@gastro-qr/shared';
import { apiFetch, getStoredStaffAuth, saveStoredStaffAuth, type StaffUser } from '@/lib/api';

const QUICK_STAFF_ACCOUNTS = [
  {
    email: 'fran@recepcion.com',
    label: 'Recepción & Admin',
    role: 'RECEPTION',
    icon: CreditCard,
  },
  {
    email: 'fran@cocina.com',
    label: 'Cocina & Barra (KDS)',
    role: 'KDS',
    icon: ChefHat,
  },
  {
    email: 'fran@mesero.com',
    label: 'Mesero / Salón',
    role: 'WAITER',
    icon: Utensils,
  },
] as const;

export function StaffLoginGate({
  allowedRoles,
  title,
  children,
}: {
  allowedRoles: UserRole[];
  title: string;
  children: (ctx: { user: StaffUser; token: string; logout: () => void }) => React.ReactNode;
}) {
  const [auth, setAuth] = useState<{ token: string; user: StaffUser } | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [email, setEmail] = useState('fran@recepcion.com');
  const [password, setPassword] = useState('1234');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const stored = getStoredStaffAuth();
    if (!stored) {
      setHydrated(true);
      return;
    }
    // Validar token guardado contra el backend antes de montar paneles
    apiFetch<{ user: StaffUser }>('/api/auth/me', { staffToken: stored.token })
      .then((res) => {
        const next = { token: stored.token, user: res.user };
        saveStoredStaffAuth(next);
        setAuth(next);
      })
      .catch(() => {
        saveStoredStaffAuth(null);
        setAuth(null);
        setError('Tu sesión anterior expiró. Ingresa nuevamente.');
      })
      .finally(() => {
        setHydrated(true);
      });
  }, []);

  useEffect(() => {
    const onUnauth = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      saveStoredStaffAuth(null);
      setAuth(null);
      setError(detail || 'Tu sesión expiró. Ingresa nuevamente.');
    };
    window.addEventListener('gastro:staff-unauthorized', onUnauth);
    return () => window.removeEventListener('gastro:staff-unauthorized', onUnauth);
  }, []);

  const performLogin = async (loginEmail: string, loginPass: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ accessToken: string; user: StaffUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail.trim(), password: loginPass }),
      });
      const next = { token: res.accessToken, user: res.user };
      saveStoredStaffAuth(next);
      setAuth(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Correo o contraseña incorrectos');
    } finally {
      setLoading(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    await performLogin(email, password);
  };

  const logout = () => {
    saveStoredStaffAuth(null);
    setAuth(null);
  };

  if (!hydrated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F4EFEA] p-4 text-xs font-semibold text-[#6B5E53]">
        Cargando panel del restaurante...
      </div>
    );
  }

  if (auth && allowedRoles.includes(auth.user.role)) {
    return <>{children({ user: auth.user, token: auth.token, logout })}</>;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F4EFEA] p-4 text-[#1C1612]">
      <div className="w-full max-w-md rounded-3xl border border-[#E5DDD2] bg-white p-6 shadow-xl sm:p-7">
        <div className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-[#6B5E53] hover:text-[#1C1612]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Carta / Inicio
          </Link>
          <span className="inline-flex items-center gap-1 rounded-full border border-[#E8DFD3] bg-[#FAF6F0] px-3 py-1 text-[11px] font-bold text-[#A63A14]">
            <Flame className="h-3.5 w-3.5" /> La Brasa Dorada
          </span>
        </div>

        <div className="mt-5">
          <h1 className="font-display text-3xl font-bold text-[#1C1612]">{title}</h1>
          <p className="mt-1 text-xs text-[#6B5E53]">
            Panel único del equipo: el sistema adapta las herramientas según tu usuario
            (Recepción, Cocina o Mesero).
          </p>
          {auth && !allowedRoles.includes(auth.user.role) && (
            <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
              Tu sesión actual ({auth.user.email}) no corresponde a esta vista. Ingresa con otro
              perfil abajo.
            </p>
          )}
        </div>

        <form onSubmit={handleEmailLogin} className="mt-5 space-y-3">
          <div>
            <label className="text-xs font-semibold text-[#574B40]">Correo de empleado</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fran@recepcion.com"
              className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3.5 py-2.5 text-sm"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-[#574B40]">Contraseña</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="1234"
              className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3.5 py-2.5 text-sm"
            />
          </div>
          {error && <p className="text-xs font-semibold text-rose-700">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="min-h-[44px] w-full touch-manipulation rounded-full bg-[#A63A14] py-3 text-sm font-bold text-white shadow hover:bg-[#8E300F] disabled:opacity-50"
          >
            {loading ? 'Ingresando...' : 'Ingresar al Panel'}
          </button>
        </form>

        <div className="mt-5 border-t border-[#EFE8DE] pt-4">
          <p className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-[#8C7D6F]">
            Acceso Rápido Demo (Clave: 1234)
          </p>
          <div className="space-y-2">
            {QUICK_STAFF_ACCOUNTS.map((acc) => {
              const Icon = acc.icon;
              return (
                <button
                  key={acc.email}
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword('1234');
                    void performLogin(acc.email, '1234');
                  }}
                  className="flex min-h-[44px] w-full touch-manipulation items-center justify-between rounded-2xl border border-[#E5DDD2] bg-[#FAF6F0] px-3.5 py-2.5 text-left text-xs transition hover:border-[#A63A14]"
                >
                  <span className="flex items-center gap-2 font-bold text-[#1C1612]">
                    <Icon className="h-4 w-4 text-[#A63A14]" />
                    {acc.label}
                  </span>
                  <span className="font-mono text-[11px] text-[#6B5E53]">{acc.email}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
