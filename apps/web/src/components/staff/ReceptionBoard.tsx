'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRightLeft,
  BellRing,
  Calendar,
  Check,
  CreditCard,
  Flame,
  GitMerge,
  KeyRound,
  PlusCircle,
  Receipt,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  calculateCashChangeCop,
  formatCop,
  roundCashCop,
  SOCKET_EVENTS,
  TABLE_STATUSES,
  type TableStatus,
} from '@gastro-qr/shared';
import { apiFetch, formatAssistanceLabel, type AssistanceAlertItem } from '@/lib/api';
import { useSocketRoom } from '@/lib/useSocketRoom';
import { ThermalReceiptModal } from '@/components/ThermalReceiptModal';
import type { SalonTable3D } from '@/components/Salon3DViewer';

const Salon3DViewer = dynamic(() => import('@/components/Salon3DViewer'), { ssr: false });

export interface StaffTable extends SalonTable3D {
  codeToken: string;
  mergedIntoTableId: string | null;
  sessions: Array<{
    id: string;
    sessionLabel: string;
    visitPin: string;
    pinApproved: boolean;
    status: string;
    totalCop: number;
    paidCop: number;
    balanceCop: number;
    _count?: {
      items: number;
      payments: number;
    };
  }>;
  reservations: Array<{
    id: string;
    customerName: string;
    reservedFor: string;
    partySize: number;
  }>;
}

export interface SessionDetail {
  id: string;
  sessionLabel?: string;
  visitPin: string;
  pinApproved: boolean;
  status: string;
  subtotalBaseCop: number;
  discountCop: number;
  impoconsumoCop: number;
  vatCop: number;
  tipCop: number;
  totalCop: number;
  paidCop: number;
  balanceCop: number;
  table: { id: string; number: string };
  items: Array<{
    id: string;
    itemName: string;
    quantity: number;
    unitPriceCop: number;
    modifiersTotalCop: number;
    status: string;
    isComplimentary: boolean;
    participantAlias: string;
  }>;
  payments?: Array<{
    id: string;
    method: string;
    amountCop: number;
    tipCop: number;
    status: string;
    createdAt: string;
  }>;
}

export interface ReservationRow {
  id: string;
  customerName: string;
  customerPhone: string;
  partySize: number;
  reservedFor: string;
  status: string;
  table: { number: string; zone: string };
}

export function ReceptionBoard({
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
  const [tables, setTables] = useState<StaffTable[]>([]);
  const [reservations, setReservations] = useState<ReservationRow[]>([]);
  const [assistanceAlerts, setAssistanceAlerts] = useState<AssistanceAlertItem[]>([]);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [show3D, setShow3D] = useState(false);

  const [activeSession, setActiveSession] = useState<SessionDetail | null>(null);
  const [receiptSessionId, setReceiptSessionId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const [payMethod, setPayMethod] = useState<'CASH' | 'POS_CARD'>('CASH');
  const [payAmountCop, setPayAmountCop] = useState(0);
  const [cashReceivedCop, setCashReceivedCop] = useState(0);
  const [tipCop, setTipCop] = useState(0);
  const [applyRounding, setApplyRounding] = useState(true);

  const [moveTargetId, setMoveTargetId] = useState('');
  const [mergeMasterId, setMergeMasterId] = useState('');
  const [mergeChildId, setMergeChildId] = useState('');

  const [cancelItemId, setCancelItemId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [isComplimentary, setIsComplimentary] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [tRes, rRes, qRes] = await Promise.all([
        apiFetch<StaffTable[]>('/api/tables', { staffToken: token }),
        apiFetch<ReservationRow[]>('/api/tables/reservations', { staffToken: token }),
        apiFetch<{
          assistanceRequests?: AssistanceAlertItem[];
        }>('/api/kds/waiter-queue', { staffToken: token }),
      ]);
      setTables(tRes);
      setReservations(rRes);
      setAssistanceAlerts(qRes.assistanceRequests ?? []);
      setErrMsg(null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error cargando mesas y reservas');
    }
  }, [token]);

  const loadSessionDetail = useCallback(
    async (sessionId: string) => {
      try {
        const detail = await apiFetch<SessionDetail>(`/api/sessions/staff/${sessionId}`, {
          staffToken: token,
        });
        if (detail.status === 'CLOSED' || detail.status === 'CANCELLED') {
          setActiveSession(null);
          setMsg(`La cuenta de Mesa ${detail.table.number} ya fue cerrada.`);
          return;
        }
        setActiveSession(detail);
        const pendingPhys = detail.payments?.find(
          (p) => p.status === 'INITIATED' && (p.method === 'CASH' || p.method === 'POS_CARD'),
        );
        if (pendingPhys) {
          const nextMethod = pendingPhys.method as 'CASH' | 'POS_CARD';
          const amt = Math.min(detail.balanceCop, pendingPhys.amountCop);
          setPayMethod(nextMethod);
          setPayAmountCop(amt);
          setTipCop(pendingPhys.tipCop);
          setCashReceivedCop(amt + pendingPhys.tipCop);
        } else {
          setPayAmountCop(detail.balanceCop);
          setCashReceivedCop(detail.balanceCop);
          setTipCop(0);
        }
        setErrMsg(null);
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : 'No se pudo cargar el folio de la mesa');
      }
    },
    [token],
  );

  const refreshAll = useCallback(() => {
    void loadData();
    if (activeSession) void loadSessionDetail(activeSession.id);
  }, [loadData, loadSessionDetail, activeSession]);

  const { socket, connected } = useSocketRoom({
    restaurantId,
    branchId,
    channel: 'reception',
    token,
    onFallbackPoll: refreshAll,
  });

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!socket) return;
    socket.on(SOCKET_EVENTS.TABLE_STATUS_CHANGED, refreshAll);
    socket.on(SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, refreshAll);
    socket.on(SOCKET_EVENTS.ORDER_ROUND_CREATED, refreshAll);
    socket.on(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, refreshAll);
    socket.on(SOCKET_EVENTS.PAYMENT_UPDATED, refreshAll);
    socket.on(SOCKET_EVENTS.WAITER_ASSISTANCE_REQUESTED, refreshAll);
    return () => {
      socket.off(SOCKET_EVENTS.TABLE_STATUS_CHANGED, refreshAll);
      socket.off(SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, refreshAll);
      socket.off(SOCKET_EVENTS.ORDER_ROUND_CREATED, refreshAll);
      socket.off(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, refreshAll);
      socket.off(SOCKET_EVENTS.PAYMENT_UPDATED, refreshAll);
      socket.off(SOCKET_EVENTS.WAITER_ASSISTANCE_REQUESTED, refreshAll);
    };
  }, [socket, refreshAll]);

  const resolveAssistanceAlert = async (id: string) => {
    try {
      await apiFetch(`/api/kds/assistance/${id}/resolve`, {
        method: 'POST',
        staffToken: token,
      });
      await loadData();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo marcar el llamado como atendido');
    }
  };

  const openSession = async (tableId: string, allowSplitSession = false) => {
    try {
      const res = await apiFetch<{ id: string; visitPin: string }>(
        `/api/sessions/staff/open/${tableId}`,
        {
          method: 'POST',
          staffToken: token,
          body: JSON.stringify({
            label: allowSplitSession ? `Cuenta ${Date.now().toString().slice(-3)}` : 'Principal',
            allowSplitSession,
          }),
        },
      );
      setMsg(`Mesa habilitada. PIN de acceso para el cliente: ${res.visitPin}`);
      await loadData();
      await loadSessionDetail(res.id);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo abrir la mesa');
    }
  };

  const approvePending = async (sessionId: string) => {
    try {
      await apiFetch(`/api/sessions/staff/${sessionId}/approve`, {
        method: 'POST',
        staffToken: token,
      });
      setMsg('Sesión aprobada para operar desde QR.');
      await loadData();
      await loadSessionDetail(sessionId);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error aprobando sesión');
    }
  };

  const removeEmptySession = async (sessionId: string) => {
    try {
      const res = await apiFetch<{ ok: boolean; tableFreed?: boolean }>(
        `/api/sessions/staff/${sessionId}`,
        {
          method: 'DELETE',
          staffToken: token,
        },
      );
      setMsg(
        res.tableFreed
          ? 'Cuenta eliminada y mesa liberada para nuevos clientes.'
          : 'Cuenta eliminada correctamente.',
      );
      if (activeSession?.id === sessionId) {
        setActiveSession(null);
      }
      await loadData();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo eliminar la cuenta');
    }
  };

  const regeneratePin = async (sessionId: string) => {
    try {
      const res = await apiFetch<{ visitPin: string }>(
        `/api/sessions/staff/${sessionId}/reset-pin`,
        {
          method: 'POST',
          staffToken: token,
          body: JSON.stringify({ regenerate: true }),
        },
      );
      setMsg(`Nuevo PIN generado para la mesa: ${res.visitPin}`);
      await loadData();
      await loadSessionDetail(sessionId);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo regenerar el PIN');
    }
  };

  const markClean = async (tableId: string) => {
    try {
      await apiFetch(`/api/tables/${tableId}`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({ status: 'AVAILABLE' }),
      });
      await loadData();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo actualizar estado de mesa');
    }
  };

  const handleConfirmPhysicalPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    try {
      const res = await apiFetch<{ changeCop: number | null; session: SessionDetail }>(
        `/api/payments/staff/confirm-physical/${activeSession.id}`,
        {
          method: 'POST',
          staffToken: token,
          body: JSON.stringify({
            method: payMethod,
            amountCop: payAmountCop,
            tipCop,
            cashReceivedCop: payMethod === 'CASH' ? cashReceivedCop : undefined,
            applyCashRounding: applyRounding,
            idempotencyKey: `phys-${activeSession.id}-${Date.now()}`,
          }),
        },
      );
      setMsg(
        res.changeCop !== null
          ? `Ingreso confirmado en caja. Devuelta al cliente: ${formatCop(res.changeCop)}`
          : 'Ingreso con datáfono registrado.',
      );
      await loadData();
      if (res.session.status === 'CLOSED') {
        setReceiptSessionId(res.session.id);
        setActiveSession(null);
      } else {
        await loadSessionDetail(activeSession.id);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error registrando pago en caja');
    }
  };

  const handleCancelItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelItemId || !activeSession) return;
    try {
      await apiFetch(`/api/orders/items/${cancelItemId}/cancel`, {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({ reason: cancelReason, isComplimentary }),
      });
      setCancelItemId(null);
      setCancelReason('');
      setMsg(isComplimentary ? 'Ítem marcado como cortesía.' : 'Ítem anulado en cocina y cuenta.');
      await loadSessionDetail(activeSession.id);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo anular el plato');
    }
  };

  const handleMoveTable = async () => {
    if (!activeSession || !moveTargetId) return;
    try {
      await apiFetch(`/api/sessions/staff/${activeSession.id}/move`, {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({ targetTableId: moveTargetId, keepOldTableDirty: true }),
      });
      setMoveTargetId('');
      setMsg('Cuenta trasladada exitosamente.');
      await loadData();
      await loadSessionDetail(activeSession.id);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error moviendo cuenta');
    }
  };

  const handleMerge = async () => {
    if (!mergeMasterId || !mergeChildId) return;
    try {
      await apiFetch('/api/tables/merge', {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({ masterTableId: mergeMasterId, childTableIds: [mergeChildId] }),
      });
      setMergeChildId('');
      setMsg('Mesas agrupadas bajo una misma cuenta.');
      await loadData();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error uniendo mesas');
    }
  };

  const handleReservationAction = async (id: string, action: 'CHECK_IN' | 'CANCEL' | 'NO_SHOW') => {
    try {
      await apiFetch(`/api/tables/reservations/${id}/${action}`, {
        method: 'POST',
        staffToken: token,
      });
      await loadData();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error gestionando reserva');
    }
  };

  const filteredTables =
    filterStatus === 'ALL' ? tables : tables.filter((t) => t.status === filterStatus);
  const freeTables = tables.filter((t) => t.status === 'AVAILABLE');

  return (
    <section
      className={`${embedded ? '' : 'min-h-screen bg-[#F4EFEA] p-4'} text-[#1C1612]`}
    >
      <div className="mx-auto max-w-7xl space-y-5">
        {!embedded ? (
          <header className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-[#E5DDD2] bg-white px-5 py-4 shadow-sm">
            <div className="flex items-center gap-3">
              <Link
                href="/"
                className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]"
              >
                <ArrowLeft className="h-4 w-4" />
              </Link>
              <div>
                <h2 className="font-display flex items-center gap-2 text-2xl font-bold leading-none">
                  <Flame className="h-5 w-5 text-[#A63A14]" /> Recepción & Caja POS
                </h2>
                <p className="mt-1 text-xs text-[#6B5E53]">
                  Responsable: {userName} · {connected ? '● Salón en vivo' : '● Salón sincronizado'}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadData()}
                className="inline-flex min-h-[42px] touch-manipulation items-center gap-1 rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3.5 py-2 text-xs font-bold text-[#574B40]"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Actualizar
              </button>
              <button
                type="button"
                onClick={() => setShow3D((v) => !v)}
                className="min-h-[42px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-2 text-xs font-bold text-[#FAF6F0]"
              >
                {show3D ? 'Ocultar Mapa 3D' : 'Ver Mapa 3D Vivo'}
              </button>
              <button
                type="button"
                onClick={logout}
                className="min-h-[42px] touch-manipulation rounded-full border border-[#DDD3C5] px-4 py-2 text-xs font-semibold text-[#574B40]"
              >
                Cerrar Sesión
              </button>
            </div>
          </header>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#6B5E53]">
              {connected ? '● Salón en vivo' : '● Salón sincronizado'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadData()}
                className="inline-flex min-h-[38px] touch-manipulation items-center gap-1 rounded-full border border-[#DDD3C5] bg-white px-3.5 py-1.5 text-xs font-bold text-[#574B40]"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Actualizar
              </button>
              <button
                type="button"
                onClick={() => setShow3D((v) => !v)}
                className="min-h-[38px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-1.5 text-xs font-bold text-[#FAF6F0]"
              >
                {show3D ? 'Ocultar Mapa 3D' : 'Ver Mapa 3D Vivo'}
              </button>
            </div>
          </div>
        )}

        {msg && (
          <div className="rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-[#3D6B35]">
            {msg}
          </div>
        )}
        {errMsg && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-800">
            {errMsg}
          </div>
        )}

        {assistanceAlerts.length > 0 && (
          <div className="space-y-2 rounded-3xl border border-amber-300 bg-[#FEF3C7] p-4 shadow-sm">
            <h3 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-[#B45309]">
              <BellRing className="h-4 w-4" /> Llamados y Solicitudes en Mesa ({assistanceAlerts.length})
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {assistanceAlerts.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-white px-3.5 py-2.5 text-xs"
                >
                  <span className="text-[#78350F]">
                    <strong>Mesa {a.tableNumber}</strong> ({a.alias}):{' '}
                    {formatAssistanceLabel(a.type)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void resolveAssistanceAlert(a.id)}
                    className="min-h-[36px] touch-manipulation rounded-full bg-[#B45309] px-3.5 py-1 font-bold text-white"
                  >
                    Atendido
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {show3D && (
          <Salon3DViewer
            tables={tables}
            staffMode
            onSelectTable={(t) => {
              const found = tables.find((x) => x.id === t.id);
              if (found?.sessions[0]) {
                void loadSessionDetail(found.sessions[0].id);
              } else if (found?.status === 'AVAILABLE') {
                void openSession(found.id);
              }
            }}
          />
        )}

        <div className="flex flex-wrap gap-2">
          {(['ALL', ...TABLE_STATUSES] as const).map((st) => (
            <button
              type="button"
              key={st}
              onClick={() => setFilterStatus(st)}
              className={`min-h-[38px] touch-manipulation rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                filterStatus === st
                  ? 'bg-[#1C1612] text-[#FAF6F0]'
                  : 'border border-[#E5DDD2] bg-white text-[#574B40]'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            <div className="grid gap-3.5 sm:grid-cols-2 md:grid-cols-3">
              {filteredTables.map((t) => {
                const stripeClass: Record<TableStatus, string> = {
                  AVAILABLE: 'border-l-[#3D6B35]',
                  RESERVED: 'border-l-[#D97706]',
                  OCCUPIED: 'border-l-[#A63A14]',
                  PAYMENT_PENDING: 'border-l-sky-600',
                  CLEANING: 'border-l-slate-400',
                  MERGED: 'border-l-purple-600',
                };
                const badgeClass: Record<TableStatus, string> = {
                  AVAILABLE: 'bg-emerald-50 text-[#3D6B35]',
                  RESERVED: 'bg-amber-50 text-amber-800',
                  OCCUPIED: 'bg-rose-50 text-[#A63A14]',
                  PAYMENT_PENDING: 'bg-sky-50 text-sky-800',
                  CLEANING: 'bg-slate-100 text-slate-700',
                  MERGED: 'bg-purple-50 text-purple-800',
                };
                return (
                  <div
                    key={t.id}
                    className={`flex flex-col justify-between rounded-2xl border border-[#E5DDD2] border-l-4 ${
                      stripeClass[t.status as TableStatus] || 'border-l-slate-300'
                    } bg-white p-4 shadow-sm`}
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="font-display text-xl font-bold">
                          Mesa {t.number}{' '}
                          <span className="font-sans text-xs font-normal text-[#6B5E53]">
                            ({t.zone})
                          </span>
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                            badgeClass[t.status as TableStatus] || 'bg-slate-100'
                          }`}
                        >
                          {t.status}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#6B5E53]">{t.capacity} puestos</p>
                      {t.status === 'RESERVED' && t.reservations[0] && (
                        <p className="mt-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800">
                          Reserva: {t.reservations[0].customerName} ({t.reservations[0].partySize}p)
                        </p>
                      )}
                      {t.status === 'MERGED' && (
                        <p className="mt-1.5 rounded-lg bg-purple-50 px-2.5 py-1 text-[11px] font-semibold text-purple-800">
                          Unida a{' '}
                          {tables.find((m) => m.id === t.mergedIntoTableId)?.number
                            ? `Mesa ${tables.find((m) => m.id === t.mergedIntoTableId)?.number}`
                            : 'mesa maestra'}
                        </p>
                      )}

                      {t.sessions.map((s) => {
                        const canDeleteEmpty = s._count
                          ? s._count.items === 0 && s._count.payments === 0
                          : s.totalCop === 0 && s.paidCop === 0;
                        return (
                          <div
                            key={s.id}
                            className="mt-2.5 flex items-stretch gap-1.5"
                          >
                            <button
                              type="button"
                              onClick={() => void loadSessionDetail(s.id)}
                              className="min-h-[44px] flex-1 touch-manipulation rounded-xl border border-[#E8DFD3] bg-[#FAF6F0] p-2.5 text-left text-xs transition hover:border-[#A63A14]"
                            >
                              <div className="flex justify-between font-bold">
                                <span>{s.sessionLabel}</span>
                                <span className="font-mono text-[#1C1612]">
                                  {formatCop(s.balanceCop)}
                                </span>
                              </div>
                              {!s.pinApproved ? (
                                <span className="text-[10px] font-bold text-[#A63A14]">
                                  ● Pendiente aprobación · PIN: {s.visitPin}
                                </span>
                              ) : (
                                <span className="font-mono text-[10px] font-bold text-[#6B5E53]">
                                  PIN mesa: {s.visitPin}
                                </span>
                              )}
                            </button>
                            {canDeleteEmpty && (
                              <button
                                type="button"
                                onClick={() => void removeEmptySession(s.id)}
                                title="Eliminar cuenta vacía / desalojar mesa"
                                className="flex min-h-[44px] min-w-[40px] touch-manipulation items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-2 text-rose-700 transition hover:bg-rose-100"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#F2EBE1] pt-2.5 text-xs">
                      {t.status === 'AVAILABLE' && (
                        <button
                          type="button"
                          onClick={() => void openSession(t.id)}
                          className="min-h-[40px] flex-1 touch-manipulation rounded-full bg-[#3D6B35] py-1.5 font-bold text-white"
                        >
                          Abrir Mesa
                        </button>
                      )}
                      {(t.status === 'OCCUPIED' || t.status === 'PAYMENT_PENDING') && (
                        <button
                          type="button"
                          onClick={() => void openSession(t.id, true)}
                          className="inline-flex min-h-[40px] touch-manipulation items-center gap-1 rounded-full border border-[#E5DDD2] bg-[#FAF6F0] px-3 py-1.5 font-bold text-[#574B40]"
                        >
                          <PlusCircle className="h-3.5 w-3.5" /> + Cuenta
                        </button>
                      )}
                      {t.status === 'CLEANING' && (
                        <button
                          type="button"
                          onClick={() => void markClean(t.id)}
                          className="min-h-[40px] flex-1 touch-manipulation rounded-full bg-[#1C1612] py-1.5 font-bold text-white"
                        >
                          Confirmar Limpia
                        </button>
                      )}
                      {t.status === 'MERGED' && (
                        <button
                          type="button"
                          onClick={() => void markClean(t.id)}
                          className="min-h-[40px] flex-1 touch-manipulation rounded-full border border-purple-300 bg-purple-50 py-1.5 font-bold text-purple-800"
                        >
                          Desagrupar
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
              <h3 className="font-display flex items-center gap-2 text-lg font-bold">
                <GitMerge className="h-4 w-4 text-purple-700" />
                Unión Temporal de Mesas
              </h3>
              <div className="mt-3 flex flex-wrap gap-2.5 text-xs">
                <select
                  value={mergeMasterId}
                  onChange={(e) => setMergeMasterId(e.target.value)}
                  className="min-h-[42px] rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/50 px-3 py-2"
                >
                  <option value="">Mesa Maestra...</option>
                  {tables
                    .filter((t) => t.status === 'AVAILABLE' || t.status === 'OCCUPIED')
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        Mesa {t.number} ({t.zone})
                      </option>
                    ))}
                </select>
                <select
                  value={mergeChildId}
                  onChange={(e) => setMergeChildId(e.target.value)}
                  className="min-h-[42px] rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/50 px-3 py-2"
                >
                  <option value="">Unir mesa libre...</option>
                  {freeTables.map((t) => (
                    <option key={t.id} value={t.id}>
                      Mesa {t.number} ({t.zone})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleMerge()}
                  className="min-h-[42px] touch-manipulation rounded-full bg-purple-700 px-4 py-2 font-bold text-white"
                >
                  Unir Mesas
                </button>
              </div>
            </div>

            <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
              <h3 className="font-display flex items-center gap-2 text-lg font-bold">
                <Calendar className="h-4 w-4 text-[#A63A14]" />
                Agenda de Reservas
              </h3>
              <div className="mt-3 space-y-2">
                {reservations.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#EFE8DE] bg-[#FAF6F0]/70 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <p className="font-bold">
                        Mesa {r.table.number} · {r.customerName} ({r.partySize}p)
                      </p>
                      <p className="text-[#6B5E53]">
                        {new Date(r.reservedFor).toLocaleString('es-CO')} ·{' '}
                        <strong>{r.status}</strong>
                      </p>
                    </div>
                    {r.status === 'CONFIRMED' && (
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleReservationAction(r.id, 'CHECK_IN')}
                          className="min-h-[38px] touch-manipulation rounded-full bg-[#3D6B35] px-3 py-1 font-bold text-white"
                        >
                          Check-In
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleReservationAction(r.id, 'NO_SHOW')}
                          className="min-h-[38px] touch-manipulation rounded-full bg-[#D97706] px-3 py-1 font-bold text-white"
                        >
                          No-Show
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleReservationAction(r.id, 'CANCEL')}
                          className="min-h-[38px] touch-manipulation rounded-full bg-rose-600 px-3 py-1 font-bold text-white"
                        >
                          Cancelar
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-md">
            {!activeSession ? (
              <div className="py-12 text-center text-sm text-[#8C7D6F]">
                Toca una mesa ocupada para ver su cuenta, aprobar cobro en efectivo/datáfono o
                imprimir tirilla.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE8DE] pb-3">
                  <div>
                    <h3 className="font-display text-2xl font-bold">
                      Folio · Mesa {activeSession.table.number}
                      {activeSession.sessionLabel ? ` · ${activeSession.sessionLabel}` : ''}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF6F0] border border-[#E5DDD2] px-2.5 py-0.5 font-mono text-xs font-bold text-[#A63A14]">
                        <KeyRound className="h-3.5 w-3.5" /> PIN mesa: {activeSession.visitPin}
                      </span>
                      <button
                        type="button"
                        onClick={() => void regeneratePin(activeSession.id)}
                        className="text-[11px] font-semibold text-[#6B5E53] underline hover:text-[#1C1612]"
                      >
                        Nuevo PIN
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReceiptSessionId(activeSession.id)}
                    className="inline-flex min-h-[40px] touch-manipulation items-center gap-1 rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3 py-1.5 text-xs font-bold"
                  >
                    <Receipt className="h-3.5 w-3.5 text-[#A63A14]" /> Tirilla 80mm
                  </button>
                </div>

                {!activeSession.pinApproved && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void approvePending(activeSession.id)}
                      className="inline-flex min-h-[44px] flex-1 touch-manipulation items-center justify-center gap-1 rounded-full bg-[#D97706] px-4 py-2.5 text-xs font-extrabold text-white"
                    >
                      <Check className="h-4 w-4" /> Aprobar Apertura
                    </button>
                    {activeSession.items.every((it) => it.status === 'CANCELLED') &&
                      activeSession.paidCop === 0 && (
                        <button
                          type="button"
                          onClick={() => void removeEmptySession(activeSession.id)}
                          className="inline-flex min-h-[44px] touch-manipulation items-center justify-center gap-1.5 rounded-full border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs font-bold text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Rechazar / Liberar
                        </button>
                      )}
                  </div>
                )}

                {activeSession.pinApproved &&
                  activeSession.items.every((it) => it.status === 'CANCELLED') &&
                  activeSession.paidCop === 0 && (
                    <button
                      type="button"
                      onClick={() => void removeEmptySession(activeSession.id)}
                      className="inline-flex min-h-[42px] w-full touch-manipulation items-center justify-center gap-1.5 rounded-full border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Eliminar Cuenta / Desalojar Mesa
                    </button>
                  )}

                <div className="flex gap-2 text-xs">
                  <select
                    value={moveTargetId}
                    onChange={(e) => setMoveTargetId(e.target.value)}
                    className="min-h-[42px] flex-1 rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/50 px-2.5 py-1.5"
                  >
                    <option value="">Trasladar a mesa libre...</option>
                    {freeTables.map((ft) => (
                      <option key={ft.id} value={ft.id}>
                        Mesa {ft.number} ({ft.zone})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleMoveTable()}
                    className="inline-flex min-h-[42px] touch-manipulation items-center gap-1 rounded-full bg-[#1C1612] px-3.5 py-1.5 font-bold text-white"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" /> Mover
                  </button>
                </div>

                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {activeSession.items.map((it) => (
                    <div
                      key={it.id}
                      className="flex items-center justify-between rounded-xl border border-[#EFE8DE] bg-[#FAF6F0]/60 px-3 py-2 text-xs"
                    >
                      <div>
                        <p className="font-bold">
                          {it.quantity}x {it.itemName}{' '}
                          {it.status === 'CANCELLED' && (
                            <span className="text-rose-600">(ANULADO)</span>
                          )}
                          {it.isComplimentary && (
                            <span className="text-[#3D6B35]">(CORTESÍA)</span>
                          )}
                        </p>
                        <p className="text-[11px] text-[#6B5E53]">
                          {it.participantAlias} · {it.status}
                        </p>
                      </div>
                      {it.status !== 'CANCELLED' && (
                        <button
                          type="button"
                          onClick={() => setCancelItemId(it.id)}
                          className="flex h-9 w-9 touch-manipulation items-center justify-center rounded-full text-rose-600 hover:bg-rose-50 hover:text-rose-800"
                          title="Anular / Cortesía"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {cancelItemId && (
                  <form
                    onSubmit={handleCancelItem}
                    className="space-y-2 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 text-xs"
                  >
                    <p className="font-bold text-rose-900">Anulación / Cortesía Auditada</p>
                    <input
                      required
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="Motivo obligatorio"
                      className="w-full rounded-xl border border-rose-300 bg-white px-3 py-2"
                    />
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={isComplimentary}
                        onChange={(e) => setIsComplimentary(e.target.checked)}
                      />
                      Marcar como Cortesía ($0 COP)
                    </label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setCancelItemId(null)}
                        className="min-h-[40px] flex-1 touch-manipulation rounded-full bg-white py-1.5 font-bold"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        className="min-h-[40px] flex-1 touch-manipulation rounded-full bg-rose-600 py-1.5 font-bold text-white"
                      >
                        Confirmar
                      </button>
                    </div>
                  </form>
                )}

                {activeSession.payments?.some(
                  (p) => p.status === 'INITIATED' || p.status === 'VERIFYING',
                ) && (
                  <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900 space-y-1">
                    <p className="font-bold">Solicitud de pago desde la mesa:</p>
                    {activeSession.payments
                      .filter((p) => p.status === 'INITIATED' || p.status === 'VERIFYING')
                      .map((p) => (
                        <p key={p.id}>
                          • {p.method} · Consumo: {formatCop(p.amountCop)} + Propina:{' '}
                          {formatCop(p.tipCop)} ({p.status})
                        </p>
                      ))}
                  </div>
                )}

                {activeSession.balanceCop > 0 && (
                  <form
                    onSubmit={handleConfirmPhysicalPayment}
                    className="space-y-3 border-t border-[#EFE8DE] pt-3 text-xs"
                  >
                    <h4 className="flex items-center justify-between font-extrabold">
                      <span className="flex items-center gap-1.5">
                        <CreditCard className="h-4 w-4 text-[#3D6B35]" /> Cobro en Caja
                      </span>
                      <span className="font-mono text-base text-[#A63A14]">
                        {formatCop(activeSession.balanceCop)}
                      </span>
                    </h4>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setPayMethod('CASH')}
                        className={`min-h-[42px] flex-1 touch-manipulation rounded-full py-2 font-bold ${
                          payMethod === 'CASH'
                            ? 'bg-[#3D6B35] text-white'
                            : 'border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]'
                        }`}
                      >
                        Efectivo
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayMethod('POS_CARD')}
                        className={`min-h-[42px] flex-1 touch-manipulation rounded-full py-2 font-bold ${
                          payMethod === 'POS_CARD'
                            ? 'bg-[#3D6B35] text-white'
                            : 'border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]'
                        }`}
                      >
                        Datáfono
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-[#6B5E53]">Abono (COP)</label>
                        <input
                          type="number"
                          value={payAmountCop}
                          onChange={(e) => setPayAmountCop(Number(e.target.value))}
                          className="mt-1 w-full rounded-xl border border-[#DDD3C5] px-2.5 py-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-[#6B5E53]">Propina (COP)</label>
                        <input
                          type="number"
                          value={tipCop}
                          onChange={(e) => setTipCop(Number(e.target.value))}
                          className="mt-1 w-full rounded-xl border border-[#DDD3C5] px-2.5 py-2 font-mono"
                        />
                      </div>
                    </div>
                    {payMethod === 'CASH' && (
                      <div className="space-y-2">
                        <div>
                          <label className="text-[11px] text-[#6B5E53]">Efectivo recibido</label>
                          <input
                            type="number"
                            value={cashReceivedCop}
                            onChange={(e) => setCashReceivedCop(Number(e.target.value))}
                            className="mt-1 w-full rounded-xl border border-[#DDD3C5] px-2.5 py-2 font-mono"
                          />
                        </div>
                        <label className="flex items-center gap-2 text-[11px] text-[#574B40]">
                          <input
                            type="checkbox"
                            checked={applyRounding}
                            onChange={(e) => setApplyRounding(e.target.checked)}
                          />
                          Redondeo práctico a $50 COP
                        </label>
                      </div>
                    )}
                    {(() => {
                      const rawDue = Math.max(0, payAmountCop) + Math.max(0, tipCop);
                      const finalDue =
                        payMethod === 'CASH' && applyRounding ? roundCashCop(rawDue, 50) : rawDue;
                      const estChange =
                        payMethod === 'CASH' ? calculateCashChangeCop(finalDue, cashReceivedCop) : 0;
                      return (
                        <div className="rounded-xl border border-[#EFE8DE] bg-[#FAF6F0] px-3 py-2 text-[11px] space-y-0.5">
                          <div className="flex justify-between font-bold text-[#1C1612]">
                            <span>Total a cobrar:</span>
                            <span className="font-mono">{formatCop(finalDue)}</span>
                          </div>
                          {payMethod === 'CASH' && (
                            <div className="flex justify-between text-[#3D6B35] font-semibold">
                              <span>Devuelta estimada:</span>
                              <span className="font-mono">{formatCop(estChange)}</span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    <button
                      type="submit"
                      className="min-h-[46px] w-full touch-manipulation rounded-full bg-[#3D6B35] py-3 font-bold text-white shadow hover:bg-[#31572A]"
                    >
                      Confirmar Pago y Cerrar Mesa
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {receiptSessionId && (
        <ThermalReceiptModal
          sessionId={receiptSessionId}
          staffToken={token}
          onClose={() => setReceiptSessionId(null)}
        />
      )}
    </section>
  );
}
