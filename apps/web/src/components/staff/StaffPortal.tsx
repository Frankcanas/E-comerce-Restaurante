'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  BarChart3,
  ChefHat,
  CreditCard,
  Flame,
  LogOut,
  QrCode,
  ShieldCheck,
  Users,
  Utensils,
} from 'lucide-react';
import { StaffLoginGate } from '@/components/StaffLoginGate';
import { KdsBoard } from '@/components/staff/KdsBoard';
import { WaiterBoard } from '@/components/staff/WaiterBoard';
import { ReceptionBoard } from '@/components/staff/ReceptionBoard';
import { AdminDashboard } from '@/components/staff/AdminDashboard';

export type ReceptionSection = 'RECEPTION' | 'QRS' | 'ADMIN' | 'TEAM' | 'GATEWAY' | 'KDS' | 'WAITER';

function ReceptionShell({
  token,
  restaurantId,
  branchId,
  userName,
  userRole,
  logout,
  initialSection = 'RECEPTION',
}: {
  token: string;
  restaurantId: string;
  branchId: string;
  userName: string;
  userRole: string;
  logout: () => void;
  initialSection?: ReceptionSection;
}) {
  const [section, setSection] = useState<ReceptionSection>(initialSection);

  const tabs: Array<{
    key: ReceptionSection;
    label: string;
    icon: typeof CreditCard;
  }> = [
    { key: 'RECEPTION', label: 'Recepción & Caja', icon: CreditCard },
    { key: 'QRS', label: 'Códigos QR (Mesas)', icon: QrCode },
    { key: 'ADMIN', label: 'Admin & Menú', icon: BarChart3 },
    { key: 'TEAM', label: 'Equipo', icon: Users },
    { key: 'GATEWAY', label: 'Pasarela Wompi', icon: ShieldCheck },
    { key: 'KDS', label: 'Cocina KDS', icon: ChefHat },
    { key: 'WAITER', label: 'Mesero', icon: Utensils },
  ];

  return (
    <div className="min-h-screen bg-[#F4EFEA] pb-10 text-[#1C1612]">
      <nav className="sticky top-0 z-30 border-b border-[#E5DDD2] bg-white/95 px-4 py-3 shadow-sm backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <p className="font-display flex items-center gap-1.5 text-lg font-bold leading-none sm:text-xl">
                <Flame className="h-4 w-4 text-[#A63A14]" /> Panel Único · La Brasa Dorada
              </p>
              <p className="mt-0.5 text-[11px] text-[#6B5E53]">
                {userName} ({userRole === 'ADMIN' ? 'Administrador' : 'Recepción / Caja'})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {tabs.map(({ key, label, icon: Icon }) => (
              <button
                type="button"
                key={key}
                onClick={() => setSection(key)}
                className={`inline-flex min-h-[42px] touch-manipulation items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold whitespace-nowrap transition ${
                  section === key
                    ? 'bg-[#A63A14] text-white shadow'
                    : 'border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40] hover:border-[#A63A14]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={logout}
              className="inline-flex min-h-[42px] touch-manipulation items-center gap-1.5 rounded-full border border-[#DDD3C5] bg-white px-3.5 py-2 text-xs font-semibold text-[#574B40] hover:border-[#A63A14]"
            >
              <LogOut className="h-3.5 w-3.5" /> Salir
            </button>
          </div>
        </div>
      </nav>

      <div className="mx-auto max-w-7xl px-4 pt-5">
        {section === 'RECEPTION' && (
          <ReceptionBoard
            embedded
            token={token}
            restaurantId={restaurantId}
            branchId={branchId}
            userName={userName}
            logout={logout}
          />
        )}
        {section === 'QRS' && (
          <AdminDashboard
            embedded
            defaultTab="QRS"
            token={token}
            restaurantId={restaurantId}
            branchId={branchId}
            userName={userName}
            logout={logout}
          />
        )}
        {section === 'ADMIN' && (
          <AdminDashboard
            embedded
            defaultTab="ANALYTICS"
            token={token}
            restaurantId={restaurantId}
            branchId={branchId}
            userName={userName}
            logout={logout}
          />
        )}
        {section === 'TEAM' && (
          <AdminDashboard
            embedded
            defaultTab="TEAM"
            token={token}
            restaurantId={restaurantId}
            branchId={branchId}
            userName={userName}
            logout={logout}
          />
        )}
        {section === 'GATEWAY' && (
          <AdminDashboard
            embedded
            defaultTab="GATEWAY"
            token={token}
            restaurantId={restaurantId}
            branchId={branchId}
            userName={userName}
            logout={logout}
          />
        )}
        {section === 'KDS' && (
          <KdsBoard
            embedded
            token={token}
            restaurantId={restaurantId}
            branchId={branchId}
            userName={userName}
            logout={logout}
          />
        )}
        {section === 'WAITER' && (
          <WaiterBoard
            embedded
            token={token}
            restaurantId={restaurantId}
            branchId={branchId}
            userName={userName}
            logout={logout}
          />
        )}
      </div>
    </div>
  );
}

export function StaffPortal({
  initialSection = 'RECEPTION',
}: {
  initialSection?: ReceptionSection;
}) {
  return (
    <StaffLoginGate
      allowedRoles={['ADMIN', 'RECEPTION', 'KDS', 'WAITER']}
      title="Panel Único del Restaurante"
    >
      {({ user, token, logout }) => {
        if (user.role === 'WAITER') {
          return (
            <WaiterBoard
              token={token}
              restaurantId={user.restaurantId}
              branchId={user.branchId}
              userName={user.name}
              logout={logout}
            />
          );
        }
        if (user.role === 'KDS') {
          return (
            <KdsBoard
              token={token}
              restaurantId={user.restaurantId}
              branchId={user.branchId}
              userName={user.name}
              logout={logout}
            />
          );
        }
        return (
          <ReceptionShell
            token={token}
            restaurantId={user.restaurantId}
            branchId={user.branchId}
            userName={user.name}
            userRole={user.role}
            logout={logout}
            initialSection={initialSection}
          />
        );
      }}
    </StaffLoginGate>
  );
}
