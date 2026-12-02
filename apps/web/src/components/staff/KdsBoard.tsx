'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle,
  Flame,
  RefreshCw,
  Volume2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { KITCHEN_STATIONS, SOCKET_EVENTS, type OrderItemStatus } from '@gastro-qr/shared';
import { apiFetch } from '@/lib/api';
import { useSocketRoom } from '@/lib/useSocketRoom';

export interface KdsTicket {
  id: string;
  roundNumber: number;
  tableNumber: string;
  zone: string;
  itemName: string;
  participantAlias: string;
  station: string;
  quantity: number;
  modifiers: Array<{ groupName: string; optionName: string }>;
  notes: string | null;
  status: OrderItemStatus;
  prepTimeTargetMin: number;
  createdAt: string;
}

export interface MenuStockItem {
  id: string;
  name: string;
  station: string;
  isAvailable: boolean;
}

function playBeep() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch {
    // Ignorar si el navegador bloquea audio sin gesto previo
  }
}

export function KdsBoard({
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
  const [station, setStation] = useState<string>('ALL');
  const [tickets, setTickets] = useState<KdsTicket[]>([]);
  const [menuStock, setMenuStock] = useState<MenuStockItem[]>([]);
  const [shiftStarted, setShiftStarted] = useState(embedded);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [stockDrawerOpen, setStockDrawerOpen] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const [kdsRes, menuRes] = await Promise.all([
        apiFetch<KdsTicket[]>(`/api/kds/snapshot?station=${station}`, { staffToken: token }),
        apiFetch<{ items: MenuStockItem[] }>(
          `/api/menu/public?restaurantId=${restaurantId}&branchId=${branchId}`,
        ),
      ]);
      setTickets(kdsRes);
      setMenuStock(menuRes.items);
      setErrMsg(null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error cargando comandas de cocina');
    }
  }, [station, token, restaurantId, branchId]);

  const { socket, connected, disconnectedSeconds } = useSocketRoom({
    restaurantId,
    branchId,
    channel: 'kds',
    station,
    enabled: shiftStarted,
    onFallbackPoll: loadSnapshot,
  });

  useEffect(() => {
    if (!shiftStarted) return;
    void loadSnapshot();
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [shiftStarted, loadSnapshot]);

  useEffect(() => {
    if (!socket || !shiftStarted) return;
    const onNewRound = () => {
      playBeep();
      void loadSnapshot();
    };
    const onStatus = () => void loadSnapshot();
    const onConnect = () => void loadSnapshot();
    socket.on(SOCKET_EVENTS.ORDER_ROUND_CREATED, onNewRound);
    socket.on(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, onStatus);
    socket.on(SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, onStatus);
    socket.on('connect', onConnect);
    return () => {
      socket.off(SOCKET_EVENTS.ORDER_ROUND_CREATED, onNewRound);
      socket.off(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, onStatus);
      socket.off(SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, onStatus);
      socket.off('connect', onConnect);
    };
  }, [socket, shiftStarted, loadSnapshot]);

  const startShift = async () => {
    playBeep();
    setShiftStarted(true);
    try {
      const wl = await (
        navigator as unknown as { wakeLock?: { request: (t: string) => Promise<unknown> } }
      ).wakeLock?.request('screen');
      if (wl) setWakeLockActive(true);
    } catch {
      setWakeLockActive(false);
    }
  };

  const advanceStatus = async (id: string, status: OrderItemStatus) => {
    try {
      await apiFetch(`/api/kds/items/${id}/status`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({ status }),
      });
      await loadSnapshot();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo actualizar la comanda');
    }
  };

  const toggleMenuStock = async (item: MenuStockItem) => {
    try {
      await apiFetch(`/api/menu/${item.id}/availability`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({ isAvailable: !item.isAvailable }),
      });
      await loadSnapshot();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo cambiar disponibilidad');
    }
  };

  if (!shiftStarted) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#141210] p-6 text-center text-[#FAF6F0]">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#A63A14] text-white shadow-xl">
          <Flame className="h-8 w-8" />
        </span>
        <h1 className="font-display mt-4 text-3xl font-bold">KDS Parrilla, Cocina y Barra</h1>
        <p className="mt-1 max-w-md text-sm text-[#B8ABA0]">
          Turno de {userName} · Activa alerta sonora y bloqueo de pantalla para servicio continuo.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={startShift}
            className="inline-flex min-h-[48px] touch-manipulation items-center gap-2 rounded-full bg-[#D97706] px-8 py-3.5 text-sm font-extrabold text-[#141210] shadow-lg hover:bg-[#F59E0B]"
          >
            <Volume2 className="h-5 w-5" />
            Iniciar Servicio KDS
          </button>
          <button
            type="button"
            onClick={logout}
            className="min-h-[48px] touch-manipulation rounded-full border border-white/20 px-6 py-3 text-sm font-semibold text-[#D6CBC0] hover:bg-white/10"
          >
            Cerrar Sesión
          </button>
        </div>
      </div>
    );
  }

  return (
    <section
      className={`${embedded ? 'rounded-3xl border border-white/10' : 'min-h-screen'} bg-[#141210] p-4 text-[#FAF6F0] sm:p-5`}
    >
      {disconnectedSeconds >= 10 && !errMsg && (
        <div className="mb-4 flex items-center justify-center gap-2 rounded-2xl bg-[#92400E] px-4 py-2.5 text-xs font-extrabold text-amber-100">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Modo respaldo HTTP cada 4s ({disconnectedSeconds}s sin socket en vivo)
        </div>
      )}

      {errMsg && (
        <div className="mb-4 rounded-2xl border border-rose-500/40 bg-rose-950/70 px-4 py-3 text-xs font-bold text-rose-200">
          {errMsg}
        </div>
      )}

      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div className="flex items-center gap-3">
          {!embedded && (
            <Link
              href="/"
              className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-full bg-white/10 text-[#FAF6F0] hover:bg-white/20"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
          )}
          <div>
            <h2 className="font-display text-2xl font-bold leading-none">
              KDS · La Brasa Dorada
            </h2>
            <p className="mt-1 text-xs text-[#B8ABA0]">
              {userName} · {wakeLockActive ? 'Pantalla siempre encendida' : 'Cocina en vivo'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold ${
              connected
                ? 'border border-emerald-700/50 bg-emerald-950/80 text-emerald-300'
                : 'border border-amber-700/50 bg-amber-950/80 text-amber-300'
            }`}
          >
            {connected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {connected ? 'En vivo' : 'Respaldo HTTP'}
          </span>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            className="inline-flex min-h-[40px] touch-manipulation items-center gap-1 rounded-full bg-white/10 px-3.5 py-2 text-xs font-semibold text-[#FAF6F0] hover:bg-white/20"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Actualizar
          </button>
          <button
            type="button"
            onClick={() => setStockDrawerOpen((v) => !v)}
            className="min-h-[40px] touch-manipulation rounded-full bg-[#A63A14] px-4 py-2 text-xs font-bold text-white hover:bg-[#8E300F]"
          >
            Marcar Agotado (1 clic)
          </button>
          {!embedded && (
            <button
              type="button"
              onClick={logout}
              className="min-h-[40px] touch-manipulation rounded-full border border-white/15 px-3.5 py-2 text-xs font-semibold text-[#D6CBC0]"
            >
              Cerrar Turno
            </button>
          )}
        </div>
      </header>

      <div className="mt-4 flex flex-wrap gap-2">
        {['ALL', ...KITCHEN_STATIONS].map((st) => (
          <button
            type="button"
            key={st}
            onClick={() => setStation(st)}
            className={`min-h-[40px] touch-manipulation rounded-full px-4 py-2 text-xs font-bold transition ${
              station === st
                ? 'bg-[#D97706] text-[#141210]'
                : 'bg-white/5 text-[#D6CBC0] hover:bg-white/10'
            }`}
          >
            {st === 'ALL' ? 'Todas las Estaciones' : st.replace('_', ' ')}
          </button>
        ))}
      </div>

      {stockDrawerOpen && (
        <div className="mt-4 rounded-2xl border border-white/10 bg-[#1E1A16] p-4">
          <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#FCD34D]">
            Disponibilidad Instantánea en Carta QR
          </h3>
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {menuStock.map((m) => (
              <button
                type="button"
                key={m.id}
                onClick={() => void toggleMenuStock(m)}
                className={`flex min-h-[44px] touch-manipulation items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-semibold ${
                  m.isAvailable
                    ? 'border-emerald-700/40 bg-emerald-950/30 text-emerald-200'
                    : 'border-rose-500 bg-rose-950/70 text-rose-200'
                }`}
              >
                <span className="truncate pr-2">{m.name}</span>
                <span className="font-mono font-bold">{m.isAvailable ? 'DISP' : 'AGOT'}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {tickets.length === 0 ? (
          <div className="col-span-full rounded-3xl border border-dashed border-white/10 py-16 text-center text-sm text-[#8C7D6F]">
            Sin comandas activas en esta estación.
          </div>
        ) : (
          tickets.map((t) => {
            const elapsedSec = Math.max(
              0,
              Math.floor((nowMs - new Date(t.createdAt).getTime()) / 1000),
            );
            const targetSec = t.prepTimeTargetMin * 60;
            const ratio = elapsedSec / targetSec;
            const headerBg =
              ratio >= 1
                ? 'bg-[#B91C1C] text-white'
                : ratio >= 0.75
                  ? 'bg-[#D97706] text-[#141210]'
                  : 'bg-[#3D6B35] text-white';

            const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
            const secs = String(elapsedSec % 60).padStart(2, '0');

            return (
              <div
                key={t.id}
                className="flex flex-col justify-between overflow-hidden rounded-2xl bg-[#FDFBF7] text-[#1C1612] shadow-xl"
              >
                <div>
                  <div className={`flex items-center justify-between px-4 py-2.5 ${headerBg}`}>
                    <span className="text-sm font-extrabold">
                      Mesa {t.tableNumber} · Ronda {t.roundNumber}
                    </span>
                    <span className="font-mono text-base font-extrabold">
                      {mins}:{secs}
                    </span>
                  </div>

                  <div className="p-4">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#8C7D6F]">
                      {t.station.replace('_', ' ')} · {t.zone}
                    </p>
                    <p className="mt-2 text-xl font-extrabold leading-snug text-[#1C1612]">
                      {t.quantity}x {t.itemName}
                    </p>
                    {t.modifiers.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {t.modifiers.map((m, idx) => (
                          <span
                            key={idx}
                            className="rounded-md border border-[#FDE68A] bg-[#FEF3C7] px-2 py-0.5 text-xs font-bold text-[#92400E]"
                          >
                            {m.optionName}
                          </span>
                        ))}
                      </div>
                    )}
                    {t.notes && (
                      <p className="mt-2.5 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs font-extrabold text-rose-800">
                        NOTA: {t.notes}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex gap-2 border-t border-[#EFE8DE] bg-[#F5EFE6] p-3">
                  {t.status === 'RECEIVED' && (
                    <button
                      type="button"
                      onClick={() => void advanceStatus(t.id, 'PREPARING')}
                      className="min-h-[44px] flex-1 touch-manipulation rounded-xl bg-[#D97706] py-3 text-xs font-extrabold text-white hover:bg-[#B45309]"
                    >
                      En Fuego / Prep.
                    </button>
                  )}
                  {(t.status === 'RECEIVED' || t.status === 'PREPARING') && (
                    <button
                      type="button"
                      onClick={() => void advanceStatus(t.id, 'READY')}
                      className="inline-flex min-h-[44px] flex-1 touch-manipulation items-center justify-center gap-1 rounded-xl bg-[#3D6B35] py-3 text-xs font-extrabold text-white hover:bg-[#31572A]"
                    >
                      <CheckCircle className="h-4 w-4" />
                      Listo
                    </button>
                  )}
                  {t.status === 'READY' && (
                    <span className="w-full rounded-xl bg-emerald-100 py-2.5 text-center text-xs font-extrabold text-[#3D6B35]">
                      Listo — Esperando Mesero
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
