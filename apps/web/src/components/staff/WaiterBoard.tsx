'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  BellRing,
  Check,
  CreditCard,
  Flame,
  RefreshCw,
  Sparkles,
  Utensils,
} from 'lucide-react';
import { formatCop, SOCKET_EVENTS } from '@gastro-qr/shared';
import { apiFetch, formatAssistanceLabel, type AssistanceAlertItem } from '@/lib/api';
import { useSocketRoom } from '@/lib/useSocketRoom';

export interface WaiterQueueData {
  readyItems: Array<{
    id: string;
    tableNumber: string;
    zone: string;
    station: string;
    itemName: string;
    quantity: number;
    roundNumber: number;
  }>;
  cleaningTables: Array<{ id: string; number: string; zone: string }>;
  paymentPendingTables: Array<{
    id: string;
    balanceCop: number;
    table: { number: string; zone: string };
    payments: Array<{ method: string; amountCop: number; tipCop: number }>;
  }>;
  assistanceRequests?: AssistanceAlertItem[];
}

export function WaiterBoard({
  token,
  restaurantId,
  branchId,
  userName,
  logout,
  embedded = false,
}: {
  token: string;
  restaurantId: string;
  branchId: string;
  userName: string;
  logout: () => void;
  embedded?: boolean;
}) {
  const [queue, setQueue] = useState<WaiterQueueData | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    try {
      const res = await apiFetch<WaiterQueueData>('/api/kds/waiter-queue', { staffToken: token });
      setQueue(res);
      setErrMsg(null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo cargar la cola del mesero');
    }
  }, [token]);

  const { socket, connected } = useSocketRoom({
    restaurantId,
    branchId,
    channel: 'waiters',
    onFallbackPoll: loadQueue,
  });

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (!socket) return;
    const reload = () => void loadQueue();

    socket.on(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, reload);
    socket.on(SOCKET_EVENTS.TABLE_STATUS_CHANGED, reload);
    socket.on(SOCKET_EVENTS.PAYMENT_UPDATED, reload);
    socket.on(SOCKET_EVENTS.WAITER_ASSISTANCE_REQUESTED, reload);
    return () => {
      socket.off(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, reload);
      socket.off(SOCKET_EVENTS.TABLE_STATUS_CHANGED, reload);
      socket.off(SOCKET_EVENTS.PAYMENT_UPDATED, reload);
      socket.off(SOCKET_EVENTS.WAITER_ASSISTANCE_REQUESTED, reload);
    };
  }, [socket, loadQueue]);

  const resolveAlert = async (id: string) => {
    try {
      await apiFetch(`/api/kds/assistance/${id}/resolve`, {
        method: 'POST',
        staffToken: token,
      });
      await loadQueue();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo marcar como atendido');
    }
  };

  const alerts = queue?.assistanceRequests ?? [];

  const markDelivered = async (id: string) => {
    try {
      await apiFetch(`/api/kds/items/${id}/status`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({ status: 'DELIVERED' }),
      });
      await loadQueue();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error marcando entrega');
    }
  };

  const markClean = async (tableId: string) => {
    try {
      await apiFetch(`/api/tables/${tableId}`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({ status: 'AVAILABLE' }),
      });
      await loadQueue();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error liberando mesa');
    }
  };

  return (
    <section
      className={`${embedded ? '' : 'min-h-screen bg-[#FAF6F0] p-4'} text-[#1C1612]`}
    >
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-2 rounded-3xl border border-[#E8DFD3] bg-white px-4 py-3.5 shadow-sm">
          <div className="flex items-center gap-3">
            {!embedded && (
              <Link
                href="/"
                className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]"
              >
                <ArrowLeft className="h-4 w-4" />
              </Link>
            )}
            <div>
              <h2 className="font-display flex items-center gap-1.5 text-xl font-bold leading-none">
                <Flame className="h-4 w-4 text-[#A63A14]" /> Servicio en Salón
              </h2>
              <p className="mt-1 text-xs text-[#6B5E53]">
                {userName} · {connected ? '● En vivo' : 'Actualización automática cada 4s'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadQueue()}
              className="inline-flex min-h-[40px] touch-manipulation items-center gap-1 rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3 py-1.5 text-xs font-semibold text-[#574B40]"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Actualizar
            </button>
            {!embedded && (
              <button
                type="button"
                onClick={logout}
                className="min-h-[40px] touch-manipulation rounded-full border border-[#DDD3C5] px-4 py-1.5 text-xs font-semibold text-[#574B40]"
              >
                Salir
              </button>
            )}
          </div>
        </header>

        {errMsg && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-800">
            {errMsg}
          </div>
        )}

        {alerts.length > 0 && (
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#B45309]">
              <BellRing className="h-4 w-4" /> Llamados en Mesa ({alerts.length})
            </h3>
            {alerts.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-[#FEF3C7] p-3.5 text-xs shadow-sm"
              >
                <span className="text-[#78350F]">
                  <strong>Mesa {a.tableNumber}</strong> ({a.alias}):{' '}
                  {formatAssistanceLabel(a.type)}
                </span>
                <button
                  type="button"
                  onClick={() => void resolveAlert(a.id)}
                  className="min-h-[40px] touch-manipulation rounded-full bg-[#B45309] px-4 py-1.5 font-bold text-white"
                >
                  Atendido
                </button>
              </div>
            ))}
          </section>
        )}

        <section className="space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#3D6B35]">
            <Utensils className="h-4 w-4" /> Platos Listos en Pase ({queue?.readyItems.length ?? 0})
          </h3>
          {queue?.readyItems.length === 0 && (
            <div className="rounded-2xl border border-[#E8DFD3] bg-white p-6 text-center text-xs text-[#8C7D6F]">
              Sin platos esperando entrega en barra o cocina.
            </div>
          )}
          {queue?.readyItems.map((it) => (
            <div
              key={it.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E8DFD3] border-l-4 border-l-[#3D6B35] bg-white p-4 shadow-sm"
            >
              <div>
                <p className="text-sm font-extrabold text-[#1C1612]">
                  Mesa {it.tableNumber} · {it.quantity}x {it.itemName}
                </p>
                <p className="mt-0.5 text-xs font-semibold text-[#3D6B35]">
                  Recoger en {it.station.replace('_', ' ')} ({it.zone})
                </p>
              </div>
              <button
                type="button"
                onClick={() => void markDelivered(it.id)}
                className="inline-flex min-h-[44px] touch-manipulation items-center gap-1 rounded-full bg-[#3D6B35] px-4 py-2.5 text-xs font-bold text-white shadow hover:bg-[#31572A]"
              >
                <Check className="h-4 w-4" /> Entregado
              </button>
            </div>
          ))}
        </section>

        <section className="space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-sky-800">
            <CreditCard className="h-4 w-4" /> Solicitudes de Cuenta (
            {queue?.paymentPendingTables.length ?? 0})
          </h3>
          {queue?.paymentPendingTables.length === 0 && (
            <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5 text-center text-xs text-[#8C7D6F]">
              No hay solicitudes de cuenta pendientes.
            </div>
          )}
          {queue?.paymentPendingTables.map((s) => (
            <div
              key={s.id}
              className="rounded-2xl border border-[#E8DFD3] border-l-4 border-l-sky-600 bg-white p-4 text-xs shadow-sm"
            >
              <div className="flex justify-between font-bold">
                <span>
                  Mesa {s.table.number} ({s.table.zone})
                </span>
                <span className="font-mono text-sky-700">{formatCop(s.balanceCop)}</span>
              </div>
              {s.payments[0] && (
                <p className="mt-1 text-[#6B5E53]">
                  Método: {s.payments[0].method} · Propina: {formatCop(s.payments[0].tipCop)}
                </p>
              )}
            </div>
          ))}
        </section>

        <section className="space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#6B5E53]">
            <Sparkles className="h-4 w-4" /> Mesas por Limpiar ({queue?.cleaningTables.length ?? 0})
          </h3>
          {queue?.cleaningTables.map((t) => (
            <div
              key={t.id}
              className="flex items-center justify-between rounded-2xl border border-[#E8DFD3] bg-white p-3.5 text-xs shadow-sm"
            >
              <span>
                Mesa <strong>{t.number}</strong> ({t.zone})
              </span>
              <button
                type="button"
                onClick={() => void markClean(t.id)}
                className="min-h-[42px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-2 font-bold text-white"
              >
                Marcar Lista
              </button>
            </div>
          ))}
        </section>
      </div>
    </section>
  );
}
