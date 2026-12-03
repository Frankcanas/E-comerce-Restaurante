'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarCheck, CheckCircle2, Flame, MapPin, Search, UtensilsCrossed } from 'lucide-react';
import { formatCop, SOCKET_EVENTS } from '@gastro-qr/shared';
import { apiFetch, DEFAULT_BRANCH_ID, DEFAULT_RESTAURANT_ID } from '@/lib/api';
import { useSocketRoom } from '@/lib/useSocketRoom';
import { resolveDishImage } from '@/lib/dishImages';
import type { SalonTable3D } from '@/components/Salon3DViewer';

const Salon3DViewer = dynamic(() => import('@/components/Salon3DViewer'), {
  ssr: false,
  loading: () => (
    <div className="flex h-[490px] items-center justify-center rounded-3xl border border-[#E8DFD3] bg-[#1C1612] text-sm text-[#E7DDD1]">
      Cargando plano 3D del salón...
    </div>
  ),
});

interface PublicSalonResponse {
  restaurant: { id: string; name: string } | null;
  branch: { id: string; name: string; address: string } | null;
  tables: SalonTable3D[];
}

interface PublicMenuResponse {
  categories: Array<{ id: string; name: string }>;
  items: Array<{
    id: string;
    categoryId: string;
    name: string;
    description: string;
    priceCop: number;
    station: string;
    allergens?: string[];
    imageUrl?: string;
    estimatedRangeLabel: string;
    isAvailable: boolean;
  }>;
}

export default function SalonPage() {
  const [tab, setTab] = useState<'3D' | 'MENU'>('3D');
  const [salon, setSalon] = useState<PublicSalonResponse | null>(null);
  const [menu, setMenu] = useState<PublicMenuResponse | null>(null);
  const [selected, setSelected] = useState<SalonTable3D | null>(null);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [partySize, setPartySize] = useState(2);
  const [reservedFor, setReservedFor] = useState(() => {
    const d = new Date(Date.now() + 90 * 60 * 1000);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmedReservation, setConfirmedReservation] = useState<{
    id: string;
    tableNumber: string;
    zone: string;
    customerName: string;
    partySize: number;
    reservedFor: string;
  } | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [menuSearch, setMenuSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [excludeAllergen, setExcludeAllergen] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [salonRes, menuRes] = await Promise.all([
        apiFetch<PublicSalonResponse>(
          `/api/tables/public-salon?restaurantId=${DEFAULT_RESTAURANT_ID}&branchId=${DEFAULT_BRANCH_ID}`,
        ),
        apiFetch<PublicMenuResponse>(
          `/api/menu/public?restaurantId=${DEFAULT_RESTAURANT_ID}&branchId=${DEFAULT_BRANCH_ID}`,
        ),
      ]);
      setSalon(salonRes);
      setMenu(menuRes);
      setErrMsg(null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo cargar la disponibilidad');
    }
  }, []);

  const { socket, connected } = useSocketRoom({
    restaurantId: DEFAULT_RESTAURANT_ID,
    branchId: DEFAULT_BRANCH_ID,
    channel: 'public_map',
    onFallbackPoll: loadData,
  });

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!socket) return;
    const onStatus = (payload: {
      tableId: string;
      status: string;
      publicColor: 'GREEN' | 'YELLOW' | 'RED';
      publicLabel: string;
    }) => {
      setSalon((prev) =>
        prev
          ? {
              ...prev,
              tables: prev.tables.map((t) =>
                t.id === payload.tableId
                  ? {
                      ...t,
                      status: payload.status,
                      publicColor: payload.publicColor,
                      publicLabel: payload.publicLabel,
                    }
                  : t,
              ),
            }
          : prev,
      );
    };
    const onLayout = () => {
      void loadData();
    };
    const onMenu = (p: { menuItemId: string; isAvailable: boolean }) => {
      setMenu((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.id === p.menuItemId ? { ...it, isAvailable: p.isAvailable } : it,
              ),
            }
          : prev,
      );
    };
    socket.on(SOCKET_EVENTS.TABLE_STATUS_CHANGED, onStatus);
    socket.on(SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, onLayout);
    socket.on(SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, onMenu);
    return () => {
      socket.off(SOCKET_EVENTS.TABLE_STATUS_CHANGED, onStatus);
      socket.off(SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, onLayout);
      socket.off(SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, onMenu);
    };
  }, [socket, loadData]);

  const handleReserve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setMsg(null);
    setConfirmedReservation(null);
    try {
      const created = await apiFetch<{ id: string; reservedFor: string }>(
        '/api/tables/public-reservations',
        {
          method: 'POST',
          body: JSON.stringify({
            tableId: selected.id,
            customerName,
            customerPhone,
            partySize,
            reservedFor: new Date(reservedFor).toISOString(),
            notes,
          }),
        },
      );
      setConfirmedReservation({
        id: created.id,
        tableNumber: selected.number,
        zone: selected.zone,
        customerName,
        partySize,
        reservedFor: created.reservedFor || new Date(reservedFor).toISOString(),
      });
      setMsg(`¡Mesa ${selected.number} reservada! Te esperamos en Zona G.`);
      setCustomerName('');
      setCustomerPhone('');
      setNotes('');
      await loadData();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Error creando reserva');
    }
  };

  const filteredMenuItems = useMemo(() => {
    return (menu?.items ?? []).filter((it) => {
      if (selectedCategory !== 'ALL' && it.categoryId !== selectedCategory) return false;
      if (menuSearch && !it.name.toLowerCase().includes(menuSearch.toLowerCase())) return false;
      if (excludeAllergen && (it.allergens ?? []).includes(excludeAllergen)) return false;
      return true;
    });
  }, [menu?.items, selectedCategory, menuSearch, excludeAllergen]);

  const freeCount = salon?.tables.filter((t) => t.publicColor === 'GREEN').length ?? 0;

  return (
    <main className="min-h-screen bg-[#FAF6F0] pb-16 text-[#1C1612]">
      <header className="sticky top-0 z-30 border-b border-[#E8DFD3] bg-[#FAF6F0]/95 px-5 py-4 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border border-[#DFD5C7] bg-white text-[#574B40] hover:text-[#1C1612]"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <div className="flex items-center gap-2">
                <Flame className="h-4 w-4 text-[#A63A14]" />
                <h1 className="font-display text-2xl font-bold leading-none">
                  {salon?.restaurant?.name || 'La Brasa Dorada'} · Salón & Terraza
                </h1>
              </div>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-[#6B5E53]">
                <MapPin className="h-3.5 w-3.5 text-[#A63A14]" /> {salon?.branch?.name} ·{' '}
                <strong className="text-[#3D6B35]">{freeCount} mesas libres ahora</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full border px-3 py-1.5 text-[11px] font-bold ${
                connected
                  ? 'border-emerald-200 bg-emerald-50 text-[#3D6B35]'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              {connected ? '● Disponibilidad en vivo' : 'Actualización automática'}
            </span>
            <button
              type="button"
              onClick={() => setTab('3D')}
              className={`min-h-[42px] touch-manipulation rounded-full px-4 py-2 text-xs font-bold transition ${
                tab === '3D'
                  ? 'bg-[#1C1612] text-[#FAF6F0]'
                  : 'border border-[#DFD5C7] bg-white text-[#574B40]'
              }`}
            >
              Mapa 3D
            </button>
            <button
              type="button"
              onClick={() => setTab('MENU')}
              className={`inline-flex min-h-[42px] touch-manipulation items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold transition ${
                tab === 'MENU'
                  ? 'bg-[#1C1612] text-[#FAF6F0]'
                  : 'border border-[#DFD5C7] bg-white text-[#574B40]'
              }`}
            >
              <UtensilsCrossed className="h-3.5 w-3.5" /> Carta de Consulta
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto mt-6 max-w-6xl px-5">
        {errMsg && (
          <div className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-800">
            {errMsg}
          </div>
        )}
        {tab === '3D' ? (
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              {salon && (
                <Salon3DViewer
                  tables={salon.tables}
                  selectedTableId={selected?.id}
                  onSelectTable={(t) => {
                    setSelected(t);
                    setPartySize(Math.min(t.capacity, 2));
                    setMsg(null);
                  }}
                />
              )}
            </div>

            <div className="rounded-3xl border border-[#E8DFD3] bg-white p-6 shadow-sm">
              <h2 className="font-display flex items-center gap-2 text-2xl font-bold text-[#1C1612]">
                <CalendarCheck className="h-5 w-5 text-[#A63A14]" />
                Reservar Mesa
              </h2>
              {!selected ? (
                <div className="mt-4 rounded-2xl bg-[#FAF6F0] p-4 text-xs leading-relaxed text-[#6B5E53] border border-[#EFE8DE]">
                  Toca cualquier mesa en el plano 3D del restaurante para conocer su ubicación en
                  Salón o Terraza y apartarla al instante.
                </div>
              ) : (
                <div className="mt-4 space-y-4">
                  <div className="rounded-2xl bg-[#FAF6F0] p-4 border border-[#E8DFD3]">
                    <div className="flex items-center justify-between">
                      <span className="font-display text-xl font-bold text-[#1C1612]">
                        Mesa {selected.number}
                      </span>
                      <span
                        className={`rounded-full px-3 py-0.5 text-[11px] font-bold ${
                          selected.publicColor === 'GREEN'
                            ? 'bg-emerald-100 text-[#3D6B35]'
                            : selected.publicColor === 'YELLOW'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-[#A63A14]'
                        }`}
                      >
                        {selected.publicLabel}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#6B5E53]">
                      Ambiente: <strong>{selected.zone}</strong> · Hasta{' '}
                      <strong>{selected.capacity} comensales</strong>
                    </p>
                    {selected.publicColor !== 'GREEN' && (
                      <p className="mt-2 rounded-xl bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800">
                        Ahora mismo figura como {(selected.publicLabel ?? 'no disponible').toLowerCase()};
                        puedes reservarla para un horario posterior.
                      </p>
                    )}
                  </div>

                  <form onSubmit={handleReserve} className="space-y-3">
                    <div>
                      <label className="text-xs font-semibold text-[#574B40]">Nombre completo</label>
                      <input
                        required
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Ej. Carolina Méndez"
                        className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3.5 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-[#574B40]">Celular / WhatsApp</label>
                      <input
                        required
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="+57 300 123 4567"
                        className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3.5 py-2 text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-xs font-semibold text-[#574B40]">Comensales</label>
                        <input
                          type="number"
                          min={1}
                          max={selected.capacity}
                          value={partySize}
                          onChange={(e) => setPartySize(Number(e.target.value))}
                          className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-[#574B40]">Fecha y hora</label>
                        <input
                          type="datetime-local"
                          value={reservedFor}
                          onChange={(e) => setReservedFor(e.target.value)}
                          className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-2.5 py-2 text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-[#574B40]">
                        Ocasión o notas (opcional)
                      </label>
                      <input
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Aniversario, alergias, silla infantil..."
                        className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3.5 py-2 text-sm"
                      />
                    </div>
                    {confirmedReservation && (
                      <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-[#3D6B35] space-y-1">
                        <p className="flex items-center gap-1.5 font-extrabold">
                          <CheckCircle2 className="h-4 w-4" /> Reserva Confirmada · #
                          {confirmedReservation.id.slice(-6).toUpperCase()}
                        </p>
                        <p>
                          Mesa <strong>{confirmedReservation.tableNumber}</strong> (
                          {confirmedReservation.zone}) · {confirmedReservation.partySize} personas
                        </p>
                        <p>
                          Fecha:{' '}
                          <strong>
                            {new Date(confirmedReservation.reservedFor).toLocaleString('es-CO')}
                          </strong>{' '}
                          (tolerancia 15 min)
                        </p>
                      </div>
                    )}
                    {msg && !confirmedReservation && (
                      <p className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs font-semibold text-rose-800">
                        {msg}
                      </p>
                    )}
                    <button
                      type="submit"
                      className="min-h-[46px] w-full touch-manipulation rounded-full bg-[#A63A14] py-3 text-sm font-bold text-white shadow hover:bg-[#8E300F]"
                    >
                      Confirmar Reserva · Mesa {selected.number}
                    </button>
                  </form>
                  {selected.codeToken && (
                    <div className="border-t border-[#EFE8DE] pt-3">
                      <Link
                        href={`/m/${selected.codeToken}`}
                        className="flex min-h-[44px] w-full touch-manipulation items-center justify-center rounded-full border border-[#DDD3C5] bg-[#FAF6F0] py-2.5 text-center text-xs font-bold text-[#1C1612] hover:border-[#A63A14]"
                      >
                        Pedir en Mesa {selected.number} (Abrir Carta QR) →
                      </Link>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2.5">
              <div className="relative min-w-[220px] flex-1">
                <Search className="absolute left-3.5 top-3 h-4 w-4 text-[#8C7D6F]" />
                <input
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder="Buscar platos, cortes, bebidas..."
                  className="min-h-[42px] w-full rounded-full border border-[#E5DDD2] bg-white py-2 pl-10 pr-4 text-sm shadow-sm placeholder:text-[#9A8C7E]"
                />
              </div>
              <select
                value={excludeAllergen}
                onChange={(e) => setExcludeAllergen(e.target.value)}
                className="min-h-[42px] rounded-full border border-[#E5DDD2] bg-white px-4 py-2 text-xs font-semibold text-[#574B40] shadow-sm"
              >
                <option value="">Todos los ingredientes</option>
                <option value="Gluten">Sin Gluten</option>
                <option value="Lácteos">Sin Lácteos</option>
                <option value="Mariscos">Sin Mariscos</option>
                <option value="Maní">Sin Maní</option>
              </select>
            </div>

            <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`min-h-[38px] touch-manipulation whitespace-nowrap rounded-full px-4 py-2 text-xs font-bold transition ${
                  selectedCategory === 'ALL'
                    ? 'bg-[#1C1612] text-[#FAF6F0]'
                    : 'border border-[#E5DDD2] bg-white text-[#574B40]'
                }`}
              >
                Toda la Carta
              </button>
              {menu?.categories.map((cat) => (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`min-h-[38px] touch-manipulation whitespace-nowrap rounded-full px-4 py-2 text-xs font-bold transition ${
                    selectedCategory === cat.id
                      ? 'bg-[#1C1612] text-[#FAF6F0]'
                      : 'border border-[#E5DDD2] bg-white text-[#574B40]'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>

            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredMenuItems.map((item) => (
                <div
                  key={item.id}
                  className="overflow-hidden rounded-3xl border border-[#E8DFD3] bg-white shadow-sm"
                >
                  <div className="relative h-44 bg-[#EFE8DE]">
                    <img
                      src={resolveDishImage(item)}
                      alt={item.name}
                      className="h-full w-full object-cover"
                    />
                    {!item.isAvailable && (
                      <span className="absolute top-3 right-3 rounded-full bg-[#A63A14] px-3 py-1 text-[11px] font-bold text-white">
                        Agotado
                      </span>
                    )}
                  </div>
                  <div className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-display text-lg font-bold text-[#1C1612]">{item.name}</h3>
                      <span className="font-mono text-sm font-bold text-[#A63A14]">
                        {formatCop(item.priceCop)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#6B5E53]">{item.description}</p>
                    <p className="mt-2.5 text-[11px] font-medium text-[#8C7D6F]">
                      Tiempo estimado hoy: {item.estimatedRangeLabel}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
