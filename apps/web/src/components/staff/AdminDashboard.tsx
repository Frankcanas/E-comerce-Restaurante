'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Download,
  FileText,
  Flame,
  LayoutGrid,
  Percent,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Users,
  Utensils,
} from 'lucide-react';
import {
  formatCop,
  KITCHEN_STATIONS,
  SOCKET_EVENTS,
  TABLE_SHAPES,
  TAX_TYPES,
  type KitchenStation,
  type TableShape,
  type TaxType,
} from '@gastro-qr/shared';
import { apiFetch, getApiUrl } from '@/lib/api';
import { useSocketRoom } from '@/lib/useSocketRoom';
import type { SalonTable3D } from '@/components/Salon3DViewer';

const Salon3DViewer = dynamic(() => import('@/components/Salon3DViewer'), { ssr: false });

export type AdminTabKey = 'ANALYTICS' | 'FLOOR' | 'QRS' | 'MENU' | 'TEAM' | 'DIAN' | 'GATEWAY';

interface WompiConfigView {
  env: 'sandbox' | 'production';
  publicKey: string;
  hasPrivateKey: boolean;
  privateKeyPreview: string;
  hasIntegritySecret: boolean;
  integritySecretPreview: string;
  hasEventsSecret: boolean;
  eventsSecretPreview: string;
  isRealConfigured: boolean;
  apiBaseUrl: string;
  webhookPath: string;
}

interface WompiConnectivityResult {
  connected: boolean;
  merchantName: string | null;
  acceptedPaymentMethods: string[];
  privateKeyValid: boolean;
  message: string;
}

interface AnalyticsDashboard {
  kpis: {
    closedTablesCount: number;
    netSalesCop: number;
    impoconsumoCop: number;
    vatCop: number;
    totalDiscountsCop: number;
    totalTipsCop: number;
    cashTipsCop: number;
    digitalTipsCop: number;
    roundingAdjustmentCop?: number;
  };
  paymentsByMethod: Record<string, { count: number; amountCop: number; tipCop: number }>;
  cancellationsSummary: {
    cancelledCount: number;
    cancelledValueCop: number;
    complimentaryCount: number;
    complimentaryValueCop: number;
  };
  topItems: Array<{ name: string; quantity: number; revenueCop: number }>;
  avgPrepMinutesByStation: Array<{
    station: string;
    avgMinutes: number;
    completedCount: number;
  }>;
  recentAudits: Array<{
    id: string;
    action: string;
    actorRole: string;
    reason: string | null;
    createdAt: string;
  }>;
}

interface InvoiceRow {
  id: string;
  docType: string;
  customerDocNumber: string;
  customerName: string;
  totalCop: number;
  dianStatus: string;
  invoiceNumber: string | null;
  cufeCude: string | null;
  retryCount: number;
}

export function AdminDashboard({
  token,
  restaurantId,
  branchId,
  userName,
  logout,
  embedded = false,
  defaultTab = 'ANALYTICS',
}: {
  token: string;
  restaurantId: string;
  branchId: string;
  userName: string;
  logout: () => void;
  embedded?: boolean;
  defaultTab?: AdminTabKey;
}) {
  const [tab, setTab] = useState<AdminTabKey>(defaultTab);
  const [analytics, setAnalytics] = useState<AnalyticsDashboard | null>(null);
  const [tables, setTables] = useState<SalonTable3D[]>([]);
  const [selectedTable, setSelectedTable] = useState<SalonTable3D | null>(null);
  const [qrPreview, setQrPreview] = useState<{
    number: string;
    url: string;
    pngDataUrl: string;
  } | null>(null);
  const [qrBaseUrl, setQrBaseUrl] = useState('');
  const [allQrs, setAllQrs] = useState<{
    baseUrl: string;
    network: { lanIps: string[]; recommendedBaseUrl: string };
    salonEntryQr: { title: string; url: string; pngDataUrl: string };
    tables: Array<{
      tableId: string;
      number: string;
      zone: string;
      capacity: number;
      status: string;
      codeToken: string;
      url: string;
      pngDataUrl: string;
    }>;
  } | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [menuItems, setMenuItems] = useState<
    Array<{
      id: string;
      categoryId: string;
      name: string;
      priceCop: number;
      station: string;
      isAvailable: boolean;
      stockQuantity: number | null;
    }>
  >([]);
  const [discounts, setDiscounts] = useState<
    Array<{ id: string; name: string; code: string | null; value: number; isHappyHour: boolean }>
  >([]);
  const [staffUsers, setStaffUsers] = useState<
    Array<{
      id: string;
      name: string;
      email: string;
      role: string;
      active: boolean;
      hasQuickPin: boolean;
    }>
  >([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const [newTableNumber, setNewTableNumber] = useState('');
  const [newTableZone, setNewTableZone] = useState('Salón');
  const [newTableShape, setNewTableShape] = useState<TableShape>('SQUARE');
  const [newTableCap, setNewTableCap] = useState(4);

  const [newCatName, setNewCatName] = useState('');
  const [newCatStation, setNewCatStation] = useState<KitchenStation>('COCINA_CALIENTE');
  const [newItemCat, setNewItemCat] = useState('');
  const [newItemName, setNewItemName] = useState('');
  const [newItemDesc, setNewItemDesc] = useState('');
  const [newItemPrice, setNewItemPrice] = useState(32000);
  const [newItemTax, setNewItemTax] = useState<TaxType>('IMPOCONSUMO_8');
  const [newItemTaxIncluded, setNewItemTaxIncluded] = useState(true);
  const [newItemStation, setNewItemStation] = useState<KitchenStation>('COCINA_CALIENTE');
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemPrice, setEditItemPrice] = useState(0);
  const [editItemStock, setEditItemStock] = useState<string>('');

  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<'WAITER' | 'KDS' | 'RECEPTION'>('WAITER');
  const [newStaffPassword, setNewStaffPassword] = useState('1234');
  const [newStaffPin, setNewStaffPin] = useState('');

  const [discName, setDiscName] = useState('');
  const [discCode, setDiscCode] = useState('');
  const [discValue, setDiscValue] = useState(15);
  const [hhStart, setHhStart] = useState('16:00');
  const [hhEnd, setHhEnd] = useState('19:00');

  const [wompiCfg, setWompiCfg] = useState<WompiConfigView | null>(null);
  const [wompiEnv, setWompiEnv] = useState<'sandbox' | 'production'>('sandbox');
  const [wompiPublicKey, setWompiPublicKey] = useState('');
  const [wompiPrivateKey, setWompiPrivateKey] = useState('');
  const [wompiIntegritySecret, setWompiIntegritySecret] = useState('');
  const [wompiEventsSecret, setWompiEventsSecret] = useState('');
  const [wompiConn, setWompiConn] = useState<WompiConnectivityResult | null>(null);
  const [wompiBusy, setWompiBusy] = useState(false);

  useEffect(() => {
    setTab(defaultTab);
  }, [defaultTab]);

  const loadAll = useCallback(async () => {
    try {
      const [dashRes, tablesRes, invRes, menuRes, discRes, wompiRes, usersRes] = await Promise.all([
        apiFetch<AnalyticsDashboard>('/api/analytics/dashboard', { staffToken: token }),
        apiFetch<SalonTable3D[]>('/api/tables', { staffToken: token }),
        apiFetch<InvoiceRow[]>('/api/billing/invoices', { staffToken: token }),
        apiFetch<{
          categories: Array<{ id: string; name: string }>;
          items: Array<{
            id: string;
            categoryId: string;
            name: string;
            priceCop: number;
            station: string;
            isAvailable: boolean;
            stockQuantity: number | null;
          }>;
        }>(`/api/menu/public?restaurantId=${restaurantId}&branchId=${branchId}`),
        apiFetch<
          Array<{ id: string; name: string; code: string | null; value: number; isHappyHour: boolean }>
        >('/api/menu/discounts', { staffToken: token }),
        apiFetch<WompiConfigView>('/api/payments/staff/wompi-config', { staffToken: token }),
        apiFetch<
          Array<{
            id: string;
            name: string;
            email: string;
            role: string;
            active: boolean;
            hasQuickPin: boolean;
          }>
        >('/api/auth/users', { staffToken: token }),
      ]);
      setAnalytics(dashRes);
      setTables(tablesRes);
      setInvoices(invRes);
      setCategories(menuRes.categories);
      setMenuItems(menuRes.items);
      setNewItemCat((prev) => prev || (menuRes.categories[0]?.id ?? ''));
      setDiscounts(discRes);
      setWompiCfg(wompiRes);
      setWompiEnv(wompiRes.env);
      if (wompiRes.publicKey) setWompiPublicKey(wompiRes.publicKey);
      setStaffUsers(usersRes);
      setErrMsg(null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error cargando panel administrativo');
    }
  }, [token, restaurantId, branchId]);

  const handleSaveWompiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setWompiBusy(true);
    setMsg(null);
    setErrMsg(null);
    try {
      const res = await apiFetch<{
        config: WompiConfigView;
        connectivity: WompiConnectivityResult;
      }>('/api/payments/staff/wompi-config', {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({
          env: wompiEnv,
          publicKey: wompiPublicKey.trim(),
          privateKey: wompiPrivateKey.trim(),
          integritySecret: wompiIntegritySecret.trim(),
          eventsSecret: wompiEventsSecret.trim(),
        }),
      });
      setWompiCfg(res.config);
      setWompiConn(res.connectivity);
      setWompiPrivateKey('');
      setWompiIntegritySecret('');
      setWompiEventsSecret('');
      setMsg(res.connectivity.message);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error guardando credenciales de Wompi');
    } finally {
      setWompiBusy(false);
    }
  };

  const handleTestWompi = async () => {
    setWompiBusy(true);
    setErrMsg(null);
    try {
      const res = await apiFetch<WompiConnectivityResult>(
        '/api/payments/staff/wompi-test-connection',
        {
          method: 'POST',
          staffToken: token,
        },
      );
      setWompiConn(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo probar conexión con Wompi');
    } finally {
      setWompiBusy(false);
    }
  };

  const fetchAllQrs = useCallback(
    async (customBase?: string) => {
      try {
        let effectiveBase = customBase?.trim();
        if (!effectiveBase && typeof window !== 'undefined') {
          const host = window.location.hostname;
          const isLocalOrLan =
            host === 'localhost' || host === '127.0.0.1' || /^(\d+\.){3}\d+$/.test(host);
          if (!isLocalOrLan) {
            effectiveBase = window.location.origin;
          }
        }
        const qs = effectiveBase ? `?baseUrl=${encodeURIComponent(effectiveBase)}` : '';
        const res = await apiFetch<NonNullable<typeof allQrs>>(`/api/tables/qrs/all${qs}`, {
          staffToken: token,
        });
        setAllQrs(res);
        if (!customBase) setQrBaseUrl(res.baseUrl);
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : 'No se pudieron generar los códigos QR');
      }
    },
    [token],
  );

  useEffect(() => {
    void loadAll();
    void fetchAllQrs();
  }, [loadAll, fetchAllQrs]);

  useEffect(() => {
    if (tab === 'FLOOR') {
      void loadAll();
    }
  }, [tab, loadAll]);

  const { socket } = useSocketRoom({
    restaurantId,
    branchId,
    channel: 'reception',
    token,
    onFallbackPoll: loadAll,
  });

  useEffect(() => {
    if (!socket) return;
    const onTablesUpdate = () => void loadAll();
    socket.on(SOCKET_EVENTS.TABLE_STATUS_CHANGED, onTablesUpdate);
    socket.on(SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, onTablesUpdate);
    socket.on(SOCKET_EVENTS.PAYMENT_UPDATED, onTablesUpdate);
    return () => {
      socket.off(SOCKET_EVENTS.TABLE_STATUS_CHANGED, onTablesUpdate);
      socket.off(SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, onTablesUpdate);
      socket.off(SOCKET_EVENTS.PAYMENT_UPDATED, onTablesUpdate);
    };
  }, [socket, loadAll]);

  const moveSelectedTable = async (dx: number, dy: number, dRot = 0) => {
    if (!selectedTable) return;
    try {
      const updated = await apiFetch<SalonTable3D>(`/api/tables/${selectedTable.id}`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({
          posX: Number((selectedTable.posX + dx).toFixed(1)),
          posY: Number((selectedTable.posY + dy).toFixed(1)),
          rotationY: (selectedTable.rotationY + dRot) % 360,
        }),
      });
      setSelectedTable(updated);
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo mover la mesa');
    }
  };

  const handleCreateTable = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/tables', {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({
          number: newTableNumber,
          zone: newTableZone,
          shape: newTableShape,
          capacity: newTableCap,
          posX: 0,
          posY: 0,
          rotationY: 0,
        }),
      });
      setNewTableNumber('');
      setMsg('Mesa agregada al plano 3D y QR generado.');
      await loadAll();
      await fetchAllQrs(qrBaseUrl || undefined);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo crear la mesa');
    }
  };

  const fetchQr = async (tableId: string) => {
    try {
      const qs = qrBaseUrl ? `?baseUrl=${encodeURIComponent(qrBaseUrl)}` : '';
      const qr = await apiFetch<{ number: string; url: string; pngDataUrl: string }>(
        `/api/tables/${tableId}/qr${qs}`,
        { staffToken: token },
      );
      setQrPreview(qr);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Error generando QR individual');
    }
  };

  const handleCreateMenuItem = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/menu/items', {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({
          categoryId: newItemCat,
          name: newItemName,
          description: newItemDesc,
          priceCop: newItemPrice,
          taxType: newItemTax,
          taxIncluded: newItemTaxIncluded,
          station: newItemStation,
          prepTimeBaseMin: 15,
        }),
      });
      setNewItemName('');
      setNewItemDesc('');
      setMsg('Plato agregado al menú.');
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo agregar el plato');
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/menu/categories', {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({
          name: newCatName,
          sortOrder: categories.length + 1,
          defaultStation: newCatStation,
        }),
      });
      setNewCatName('');
      setMsg('Categoría creada en el menú.');
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo crear la categoría');
    }
  };

  const handleSaveMenuItemEdit = async (itemId: string) => {
    try {
      const parsedStock =
        editItemStock.trim() === '' ? null : Math.max(0, Math.round(Number(editItemStock)));
      await apiFetch(`/api/menu/items/${itemId}`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({
          priceCop: editItemPrice,
          stockQuantity: Number.isNaN(parsedStock) ? null : parsedStock,
        }),
      });
      setEditingItemId(null);
      setMsg('Plato actualizado.');
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo actualizar el plato');
    }
  };

  const handleDeleteMenuItem = async (itemId: string, name: string) => {
    try {
      await apiFetch(`/api/menu/items/${itemId}`, {
        method: 'DELETE',
        staffToken: token,
      });
      setMsg(`Plato "${name}" retirado del catálogo.`);
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo retirar el plato');
    }
  };

  const handleDeleteDiscount = async (id: string) => {
    try {
      await apiFetch(`/api/menu/discounts/${id}`, {
        method: 'DELETE',
        staffToken: token,
      });
      setMsg('Promoción desactivada.');
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo desactivar la promoción');
    }
  };

  const handleCreateStaffUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/users', {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({
          name: newStaffName,
          email: newStaffEmail,
          role: newStaffRole,
          password: newStaffPassword,
          ...(newStaffPin.trim() ? { quickPin: newStaffPin.trim() } : {}),
        }),
      });
      setNewStaffName('');
      setNewStaffEmail('');
      setNewStaffPin('');
      setMsg('Empleado registrado en la sede.');
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo crear el empleado');
    }
  };

  const handleToggleStaffActive = async (id: string, active: boolean) => {
    try {
      await apiFetch(`/api/auth/users/${id}`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({ active: !active }),
      });
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo actualizar el empleado');
    }
  };

  const handleToggleItemAvailability = async (id: string, nextAvailable: boolean) => {
    try {
      await apiFetch(`/api/menu/${id}/availability`, {
        method: 'PATCH',
        staffToken: token,
        body: JSON.stringify({ isAvailable: nextAvailable }),
      });
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo actualizar disponibilidad');
    }
  };

  const handleDeleteSelectedTable = async () => {
    if (!selectedTable) return;
    try {
      await apiFetch(`/api/tables/${selectedTable.id}`, {
        method: 'DELETE',
        staffToken: token,
      });
      setSelectedTable(null);
      setMsg(`Mesa ${selectedTable.number} retirada del salón.`);
      await loadAll();
      await fetchAllQrs(qrBaseUrl || undefined);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo eliminar la mesa');
    }
  };

  const handleCreateDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/menu/discounts', {
        method: 'POST',
        staffToken: token,
        body: JSON.stringify({
          name: discName,
          code: discCode || null,
          type: 'PERCENT',
          value: discValue,
          isHappyHour: !discCode,
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          startTime: discCode ? null : hhStart,
          endTime: discCode ? null : hhEnd,
        }),
      });
      setDiscName('');
      setDiscCode('');
      setMsg('Regla promocional activada en backend.');
      await loadAll();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo crear la promoción');
    }
  };

  const exportCsv = async () => {
    try {
      const res = await fetch(`${getApiUrl()}/api/analytics/export-csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'cierre-caja-gastro-qr.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'No se pudo exportar el CSV');
    }
  };

  const maxDishQty = Math.max(1, ...(analytics?.topItems.map((i) => i.quantity) ?? [1]));

  return (
    <section
      className={`${embedded ? '' : 'min-h-screen bg-[#F4EFEA] p-4'} text-[#1C1612]`}
    >
      <div className="mx-auto max-w-7xl space-y-5">
        {!embedded && (
          <header className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-[#E5DDD2] bg-white px-5 py-4 shadow-sm print:hidden">
            <div className="flex items-center gap-3">
              <Link
                href="/"
                className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]"
              >
                <ArrowLeft className="h-4 w-4" />
              </Link>
              <div>
                <h2 className="font-display flex items-center gap-2 text-2xl font-bold leading-none">
                  <Flame className="h-5 w-5 text-[#A63A14]" /> Administración & Códigos QR
                </h2>
                <p className="mt-1 text-xs text-[#6B5E53]">Responsable: {userName}</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['QRS', 'Códigos QR (Mesas)', QrCode],
                  ['ANALYTICS', 'Analítica', BarChart3],
                  ['FLOOR', 'Editor Salón 3D', LayoutGrid],
                  ['MENU', 'Carta & Promociones', Utensils],
                  ['TEAM', 'Equipo & PINs', Users],
                  ['DIAN', 'Facturación DIAN', FileText],
                  ['GATEWAY', 'Pasarela Wompi', ShieldCheck],
                ] as const
              ).map(([k, label, Icon]) => (
                <button
                  type="button"
                  key={k}
                  onClick={() => setTab(k)}
                  className={`inline-flex min-h-[40px] touch-manipulation items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold transition ${
                    tab === k
                      ? 'bg-[#1C1612] text-[#FAF6F0]'
                      : 'border border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={logout}
                className="min-h-[40px] touch-manipulation rounded-full border border-[#DDD3C5] px-4 py-2 text-xs font-semibold text-[#574B40]"
              >
                Salir
              </button>
            </div>
          </header>
        )}

        {embedded && defaultTab === 'ANALYTICS' && (
          <div className="flex flex-wrap gap-2 print:hidden">
            {(
              [
                ['ANALYTICS', 'Analítica', BarChart3],
                ['FLOOR', 'Editor Salón 3D', LayoutGrid],
                ['MENU', 'Carta & Promociones', Utensils],
                ['DIAN', 'Facturación DIAN', FileText],
              ] as const
            ).map(([k, label, Icon]) => (
              <button
                type="button"
                key={k}
                onClick={() => setTab(k)}
                className={`inline-flex min-h-[38px] touch-manipulation items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-bold transition ${
                  tab === k
                    ? 'bg-[#1C1612] text-[#FAF6F0]'
                    : 'border border-[#E5DDD2] bg-white text-[#574B40]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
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

        {tab === 'QRS' && !allQrs && (
          <div className="rounded-3xl border border-[#E5DDD2] bg-white p-6 text-center text-xs shadow-sm">
            <p className="font-semibold text-[#6B5E53]">
              Generando códigos QR de las mesas...
            </p>
            <button
              type="button"
              onClick={() => void fetchAllQrs(qrBaseUrl || undefined)}
              className="mt-3 min-h-[40px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-2 font-bold text-white"
            >
              Reintentar generación de QRs
            </button>
          </div>
        )}

        {tab === 'QRS' && allQrs && (
          <div className="space-y-5">
            <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm print:hidden">
              <h3 className="font-display text-2xl font-bold">
                Códigos QR de Mesas (Escanea desde el Teléfono · Acceso con PIN de Mesa)
              </h3>
              <p className="mt-1 text-xs text-[#6B5E53]">
                Tu celular y este computador deben estar en el mismo Wi-Fi. URL local detectada:{' '}
                <strong className="font-mono text-[#A63A14]">
                  {allQrs.network.recommendedBaseUrl}
                </strong>
              </p>
              <div className="mt-3 flex flex-wrap gap-2 text-xs">
                <input
                  value={qrBaseUrl}
                  onChange={(e) => setQrBaseUrl(e.target.value)}
                  placeholder="http://192.168.x.x:3000"
                  className="min-h-[42px] min-w-[240px] flex-1 rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/50 px-3.5 py-2 font-mono"
                />
                <button
                  type="button"
                  onClick={() => void fetchAllQrs(qrBaseUrl)}
                  className="min-h-[42px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-2 font-bold text-white"
                >
                  Regenerar QRs
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[42px] touch-manipulation rounded-full bg-[#A63A14] px-4 py-2 font-bold text-white"
                >
                  Imprimir Hoja Completa
                </button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
              <div className="rounded-3xl border-2 border-[#D97706] bg-[#FDF8EC] p-4 text-center shadow-sm">
                <p className="text-[10px] font-bold uppercase tracking-widest text-[#B45309]">
                  QR Entrada / Reservas
                </p>
                <h4 className="font-display mt-0.5 text-xl font-bold">Salón 3D Público</h4>
                <img
                  src={allQrs.salonEntryQr.pngDataUrl}
                  alt="QR Salón 3D"
                  className="mx-auto my-3 h-40 w-40 rounded-2xl border border-[#E8D7B4] bg-white p-2"
                />
                <p className="break-all font-mono text-[10px] text-[#78350F]">
                  {allQrs.salonEntryQr.url}
                </p>
              </div>

              {allQrs.tables.map((t) => (
                <div
                  key={t.tableId}
                  className="rounded-3xl border border-[#E5DDD2] bg-white p-4 text-center shadow-sm"
                >
                  <p className="text-[10px] font-bold uppercase tracking-widest text-[#A63A14]">
                    {t.zone} · {t.capacity} pers.
                  </p>
                  <h4 className="font-display mt-0.5 text-xl font-bold">Mesa {t.number}</h4>
                  <img
                    src={t.pngDataUrl}
                    alt={`QR Mesa ${t.number}`}
                    className="mx-auto my-3 h-40 w-40 rounded-2xl border border-[#EFE8DE] bg-white p-2"
                  />
                  <p className="break-all font-mono text-[10px] text-[#6B5E53]">{t.url}</p>
                  <div className="mt-3 flex justify-center gap-2 print:hidden">
                    <a
                      href={t.pngDataUrl}
                      download={`qr-mesa-${t.number}.png`}
                      className="inline-flex min-h-[38px] touch-manipulation items-center rounded-full bg-[#1C1612] px-3.5 py-1.5 text-[11px] font-bold text-white"
                    >
                      Descargar
                    </a>
                    <Link
                      href={`/m/${t.codeToken}`}
                      className="inline-flex min-h-[38px] touch-manipulation items-center rounded-full border border-[#DDD3C5] px-3.5 py-1.5 text-[11px] font-bold text-[#574B40]"
                    >
                      Abrir Carta
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'ANALYTICS' && analytics && (
          <div className="space-y-5">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void exportCsv()}
                className="inline-flex min-h-[42px] touch-manipulation items-center gap-1.5 rounded-full bg-[#3D6B35] px-5 py-2.5 text-xs font-bold text-white shadow hover:bg-[#31572A]"
              >
                <Download className="h-4 w-4" /> Exportar Cierre Diario (CSV)
              </button>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
                <p className="text-xs font-semibold text-[#6B5E53]">Venta Neta (Sin Imp./Prop.)</p>
                <p className="font-mono mt-1.5 text-2xl font-bold text-[#1C1612]">
                  {formatCop(analytics.kpis.netSalesCop)}
                </p>
                <p className="mt-1 text-[11px] text-[#8C7D6F]">
                  {analytics.kpis.closedTablesCount} mesas cerradas
                </p>
              </div>
              <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
                <p className="text-xs font-semibold text-[#6B5E53]">Impuestos DIAN</p>
                <p className="font-mono mt-1.5 text-2xl font-bold text-[#A63A14]">
                  {formatCop(analytics.kpis.impoconsumoCop + analytics.kpis.vatCop)}
                </p>
                <p className="mt-1 text-[11px] text-[#6B5E53]">
                  Impoconsumo: {formatCop(analytics.kpis.impoconsumoCop)} · IVA:{' '}
                  {formatCop(analytics.kpis.vatCop)}
                </p>
              </div>
              <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
                <p className="text-xs font-semibold text-[#6B5E53]">Propinas Voluntarias</p>
                <p className="font-mono mt-1.5 text-2xl font-bold text-[#3D6B35]">
                  {formatCop(analytics.kpis.totalTipsCop)}
                </p>
                <p className="mt-1 text-[11px] text-[#6B5E53]">
                  Efectivo: {formatCop(analytics.kpis.cashTipsCop)} · Digital:{' '}
                  {formatCop(analytics.kpis.digitalTipsCop)}
                </p>
                {typeof analytics.kpis.roundingAdjustmentCop === 'number' &&
                  analytics.kpis.roundingAdjustmentCop !== 0 && (
                    <p className="mt-0.5 text-[10px] text-[#8C7D6F]">
                      Redondeo efectivo: {formatCop(analytics.kpis.roundingAdjustmentCop)}
                    </p>
                  )}
              </div>
              <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
                <p className="text-xs font-semibold text-[#6B5E53]">Anulaciones & Cortesías</p>
                <p className="font-mono mt-1.5 text-2xl font-bold text-rose-700">
                  {formatCop(
                    analytics.cancellationsSummary.cancelledValueCop +
                      analytics.cancellationsSummary.complimentaryValueCop,
                  )}
                </p>
                <p className="mt-1 text-[11px] text-[#6B5E53]">
                  Anulados: {analytics.cancellationsSummary.cancelledCount} · Cortesías:{' '}
                  {analytics.cancellationsSummary.complimentaryCount}
                </p>
              </div>
            </div>

            <div className="grid gap-5 lg:grid-cols-3">
              <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
                <h3 className="font-display text-xl font-bold">Recaudo por Método</h3>
                <div className="mt-3 space-y-2 text-xs">
                  {Object.entries(analytics.paymentsByMethod).map(([method, v]) => (
                    <div
                      key={method}
                      className="flex items-center justify-between rounded-xl border border-[#EFE8DE] bg-[#FAF6F0] px-3.5 py-2.5"
                    >
                      <span className="font-bold">
                        {method} ({v.count})
                      </span>
                      <span className="font-mono font-bold">{formatCop(v.amountCop)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
                <h3 className="font-display text-xl font-bold">Platos Más Vendidos</h3>
                <div className="mt-3 space-y-2.5 text-xs">
                  {analytics.topItems.map((it) => (
                    <div key={it.name} className="space-y-1">
                      <div className="flex justify-between font-semibold">
                        <span>
                          {it.quantity}x {it.name}
                        </span>
                        <span className="font-mono">{formatCop(it.revenueCop)}</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-[#EFE8DE]">
                        <div
                          className="h-full rounded-full bg-[#A63A14]"
                          style={{ width: `${Math.round((it.quantity / maxDishQty) * 100)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
                <h3 className="font-display text-xl font-bold">Tiempos de Cocina (KDS)</h3>
                <div className="mt-3 space-y-2 text-xs">
                  {analytics.avgPrepMinutesByStation.map((s) => (
                    <div
                      key={s.station}
                      className="flex items-center justify-between rounded-xl border border-[#EFE8DE] bg-[#FAF6F0] px-3.5 py-2.5"
                    >
                      <span className="font-bold">{s.station.replace('_', ' ')}</span>
                      <span className="font-mono font-bold text-[#3D6B35]">
                        {s.avgMinutes} min ({s.completedCount})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'FLOOR' && (
          <div className="grid gap-5 lg:grid-cols-3">
            <div className="space-y-3 lg:col-span-2">
              <Salon3DViewer
                tables={tables}
                staffMode
                selectedTableId={selectedTable?.id}
                onSelectTable={(t) => setSelectedTable(t)}
              />
              {selectedTable && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E5DDD2] bg-white p-4 text-xs shadow-sm">
                  <p className="font-bold">
                    Mesa {selectedTable.number} ·{' '}
                    <span className="text-[#A63A14]">{selectedTable.status}</span> (X:{' '}
                    {selectedTable.posX}, Z: {selectedTable.posY}, Rot: {selectedTable.rotationY}°)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void moveSelectedTable(-0.5, 0)}
                      className="min-h-[38px] touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3 py-1.5 font-bold"
                    >
                      ← Izq
                    </button>
                    <button
                      type="button"
                      onClick={() => void moveSelectedTable(0.5, 0)}
                      className="min-h-[38px] touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3 py-1.5 font-bold"
                    >
                      Der →
                    </button>
                    <button
                      type="button"
                      onClick={() => void moveSelectedTable(0, -0.5)}
                      className="min-h-[38px] touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3 py-1.5 font-bold"
                    >
                      ↑ Fondo
                    </button>
                    <button
                      type="button"
                      onClick={() => void moveSelectedTable(0, 0.5)}
                      className="min-h-[38px] touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3 py-1.5 font-bold"
                    >
                      ↓ Frente
                    </button>
                    <button
                      type="button"
                      onClick={() => void moveSelectedTable(0, 0, 45)}
                      className="min-h-[38px] touch-manipulation rounded-full bg-amber-100 px-3 py-1.5 font-bold text-amber-900"
                    >
                      Rotar 45°
                    </button>
                    <button
                      type="button"
                      onClick={() => void fetchQr(selectedTable.id)}
                      className="inline-flex min-h-[38px] touch-manipulation items-center gap-1 rounded-full bg-[#1C1612] px-3.5 py-1.5 font-bold text-white"
                    >
                      <QrCode className="h-3.5 w-3.5" /> Ver QR
                    </button>
                    {selectedTable.status !== 'OCCUPIED' &&
                      selectedTable.status !== 'PAYMENT_PENDING' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteSelectedTable()}
                          className="min-h-[38px] touch-manipulation rounded-full border border-rose-200 bg-rose-50 px-3 py-1.5 font-bold text-rose-700"
                        >
                          Eliminar
                        </button>
                      )}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-4">
              <form
                onSubmit={handleCreateTable}
                className="space-y-3 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm"
              >
                <h3 className="font-display text-xl font-bold">Añadir Mesa al Salón</h3>
                <input
                  required
                  value={newTableNumber}
                  onChange={(e) => setNewTableNumber(e.target.value)}
                  placeholder="Número (ej. M7)"
                  className="w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={newTableZone}
                    onChange={(e) => setNewTableZone(e.target.value)}
                    placeholder="Zona"
                    className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                  />
                  <select
                    value={newTableShape}
                    onChange={(e) => setNewTableShape(e.target.value as TableShape)}
                    className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                  >
                    {TABLE_SHAPES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-[#574B40]">
                    Capacidad (puestos)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={newTableCap}
                    onChange={(e) => setNewTableCap(Number(e.target.value))}
                    className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                  />
                </div>
                <button
                  type="submit"
                  className="min-h-[44px] w-full touch-manipulation rounded-full bg-[#A63A14] py-2.5 font-bold text-white"
                >
                  Crear Mesa y QR
                </button>
              </form>

              {qrPreview && (
                <div className="space-y-2.5 rounded-3xl border border-[#E5DDD2] bg-[#FAF6F0] p-5 text-center text-xs shadow-sm">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-[#A63A14]">
                    La Brasa Dorada · Hablador de Mesa
                  </p>
                  <h4 className="font-display text-2xl font-bold">Mesa {qrPreview.number}</h4>
                  <img
                    src={qrPreview.pngDataUrl}
                    alt={`QR Mesa ${qrPreview.number}`}
                    className="mx-auto h-44 w-44 rounded-2xl border border-[#DDD3C5] bg-white p-2"
                  />
                  <p className="break-all text-[10px] text-[#6B5E53]">{qrPreview.url}</p>
                  <a
                    href={qrPreview.pngDataUrl}
                    download={`qr-mesa-${qrPreview.number}.png`}
                    className="inline-flex min-h-[40px] touch-manipulation items-center gap-1.5 rounded-full bg-[#1C1612] px-4 py-2 font-bold text-white"
                  >
                    <Download className="h-3.5 w-3.5" /> Descargar PNG
                  </a>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'MENU' && (
          <div className="space-y-5">
            <div className="grid gap-5 md:grid-cols-2">
              <div className="space-y-4">
              <form
                onSubmit={handleCreateCategory}
                className="space-y-2.5 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm"
              >
                <h3 className="font-display text-lg font-bold">Nueva Categoría</h3>
                <div className="flex flex-wrap gap-2">
                  <input
                    required
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    placeholder="Ej. Cocteles de Autor"
                    className="min-w-[160px] flex-1 rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2"
                  />
                  <select
                    value={newCatStation}
                    onChange={(e) => setNewCatStation(e.target.value as KitchenStation)}
                    className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-2.5 py-2"
                  >
                    {KITCHEN_STATIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    className="min-h-[38px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-1.5 font-bold text-white"
                  >
                    Crear
                  </button>
                </div>
              </form>

              <form
                onSubmit={handleCreateMenuItem}
                className="space-y-3 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm"
              >
                <h3 className="font-display text-xl font-bold">Nuevo Plato / Bebida</h3>
                <select
                  value={newItemCat}
                  onChange={(e) => setNewItemCat(e.target.value)}
                  className="w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  required
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  placeholder="Nombre del plato"
                  className="w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                />
                <input
                  value={newItemDesc}
                  onChange={(e) => setNewItemDesc(e.target.value)}
                  placeholder="Descripción breve (opcional)"
                  className="w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                />
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    value={newItemPrice}
                    onChange={(e) => setNewItemPrice(Number(e.target.value))}
                    placeholder="Precio COP"
                    className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 font-mono"
                  />
                  <select
                    value={newItemTax}
                    onChange={(e) => setNewItemTax(e.target.value as TaxType)}
                    className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-2 py-2.5"
                  >
                    {TAX_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newItemStation}
                    onChange={(e) => setNewItemStation(e.target.value as KitchenStation)}
                    className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-2 py-2.5"
                  >
                    {KITCHEN_STATIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-center gap-2 text-[11px] font-semibold text-[#574B40]">
                  <input
                    type="checkbox"
                    checked={newItemTaxIncluded}
                    onChange={(e) => setNewItemTaxIncluded(e.target.checked)}
                  />
                  Precio al público ya incluye impuesto (Colombia)
                </label>
                <button
                  type="submit"
                  className="min-h-[44px] w-full touch-manipulation rounded-full bg-[#1C1612] py-2.5 font-bold text-white"
                >
                  Publicar en Carta
                </button>
              </form>
              </div>

              <div className="space-y-3 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm">
                <h3 className="font-display flex items-center gap-1.5 text-xl font-bold">
                  <Percent className="h-4 w-4 text-[#A63A14]" /> Cupones & Happy Hour
                </h3>
                <form onSubmit={handleCreateDiscount} className="space-y-2.5">
                  <input
                    required
                    value={discName}
                    onChange={(e) => setDiscName(e.target.value)}
                    placeholder="Nombre promoción"
                    className="w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={discCode}
                      onChange={(e) => setDiscCode(e.target.value)}
                      placeholder="Código cupón (vacío = Happy Hour)"
                      className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 uppercase"
                    />
                    <input
                      type="number"
                      min={1}
                      max={80}
                      value={discValue}
                      onChange={(e) => setDiscValue(Number(e.target.value))}
                      placeholder="% Descuento"
                      className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 font-mono"
                    />
                  </div>
                  {!discCode && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-[#6B5E53]">Inicio Happy Hour</label>
                        <input
                          type="time"
                          value={hhStart}
                          onChange={(e) => setHhStart(e.target.value)}
                          className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-[#6B5E53]">Fin Happy Hour</label>
                        <input
                          type="time"
                          value={hhEnd}
                          onChange={(e) => setHhEnd(e.target.value)}
                          className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2"
                        />
                      </div>
                    </div>
                  )}
                  <button
                    type="submit"
                    className="min-h-[44px] w-full touch-manipulation rounded-full bg-[#A63A14] py-2.5 font-bold text-white"
                  >
                    Activar Promoción
                  </button>
                </form>
                <div className="space-y-1.5 border-t border-[#EFE8DE] pt-2.5">
                  {discounts.map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#EFE8DE] bg-[#FAF6F0] px-3.5 py-2"
                    >
                      <span className="font-bold">{d.name}</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono">
                          {d.value}% · {d.code ? `Cupón ${d.code}` : 'Happy Hour'}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDiscount(d.id)}
                          className="text-rose-600 hover:text-rose-800"
                          title="Desactivar promoción"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm">
              <h3 className="font-display text-xl font-bold">
                Catálogo Activo y Disponibilidad ({menuItems.length} productos)
              </h3>
              <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {menuItems.map((it) => (
                  <div
                    key={it.id}
                    className="space-y-2 rounded-2xl border border-[#EFE8DE] bg-[#FAF6F0]/60 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-bold text-[#1C1612]">{it.name}</p>
                        <p className="font-mono text-[11px] text-[#6B5E53]">
                          {formatCop(it.priceCop)} · {it.station.replace('_', ' ')}
                          {it.stockQuantity !== null ? ` · Stock: ${it.stockQuantity}` : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleItemAvailability(it.id, !it.isAvailable)}
                          className={`min-h-[32px] touch-manipulation rounded-full px-2.5 py-1 font-bold ${
                            it.isAvailable
                              ? 'bg-emerald-100 text-[#3D6B35]'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {it.isAvailable ? 'Disp.' : 'Agot.'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (editingItemId === it.id) {
                              setEditingItemId(null);
                            } else {
                              setEditingItemId(it.id);
                              setEditItemPrice(it.priceCop);
                              setEditItemStock(
                                it.stockQuantity !== null ? String(it.stockQuantity) : '',
                              );
                            }
                          }}
                          className="min-h-[32px] rounded-full border border-[#DDD3C5] bg-white px-2.5 py-1 text-[11px] font-bold text-[#1C1612]"
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteMenuItem(it.id, it.name)}
                          className="flex h-8 w-8 items-center justify-center rounded-full text-rose-600 hover:bg-rose-50"
                          title="Eliminar plato"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    {editingItemId === it.id && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-[#E5DDD2] pt-2">
                        <input
                          type="number"
                          value={editItemPrice}
                          onChange={(e) => setEditItemPrice(Number(e.target.value))}
                          className="w-24 rounded-lg border border-[#DDD3C5] bg-white px-2 py-1 font-mono text-[11px]"
                          placeholder="Precio"
                        />
                        <input
                          type="number"
                          value={editItemStock}
                          onChange={(e) => setEditItemStock(e.target.value)}
                          className="w-20 rounded-lg border border-[#DDD3C5] bg-white px-2 py-1 font-mono text-[11px]"
                          placeholder="Stock"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveMenuItemEdit(it.id)}
                          className="rounded-full bg-[#3D6B35] px-3 py-1 text-[11px] font-bold text-white"
                        >
                          Guardar
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'TEAM' && (
          <div className="grid gap-5 md:grid-cols-2">
            <form
              onSubmit={handleCreateStaffUser}
              className="space-y-3 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm"
            >
              <h3 className="font-display flex items-center gap-2 text-xl font-bold">
                <Users className="h-4 w-4 text-[#A63A14]" /> Registrar Empleado de Sede
              </h3>
              <input
                required
                value={newStaffName}
                onChange={(e) => setNewStaffName(e.target.value)}
                placeholder="Nombre completo"
                className="w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
              />
              <input
                required
                type="email"
                value={newStaffEmail}
                onChange={(e) => setNewStaffEmail(e.target.value)}
                placeholder="correo@restaurante.com"
                className="w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
              />
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={newStaffRole}
                  onChange={(e) =>
                    setNewStaffRole(e.target.value as 'WAITER' | 'KDS' | 'RECEPTION')
                  }
                  className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-2.5 py-2.5"
                >
                  <option value="WAITER">Mesero</option>
                  <option value="KDS">Cocina / Barra</option>
                  <option value="RECEPTION">Recepción / Caja</option>
                </select>
                <input
                  required
                  type="password"
                  value={newStaffPassword}
                  onChange={(e) => setNewStaffPassword(e.target.value)}
                  placeholder="Contraseña"
                  className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5"
                />
                <input
                  value={newStaffPin}
                  onChange={(e) => setNewStaffPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="PIN (4-6 díg.)"
                  className="rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 font-mono"
                />
              </div>
              <button
                type="submit"
                className="min-h-[44px] w-full touch-manipulation rounded-full bg-[#A63A14] py-2.5 font-bold text-white"
              >
                Crear Cuenta de Equipo
              </button>
            </form>

            <div className="space-y-3 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm">
              <h3 className="font-display text-xl font-bold">
                Equipo Activo ({staffUsers.length})
              </h3>
              <div className="space-y-2">
                {staffUsers.map((u) => (
                  <div
                    key={u.id}
                    className="flex items-center justify-between gap-2 rounded-2xl border border-[#EFE8DE] bg-[#FAF6F0]/60 px-3.5 py-2.5"
                  >
                    <div>
                      <p className="font-bold text-[#1C1612]">
                        {u.name}{' '}
                        <span className="ml-1 rounded-full bg-[#1C1612] px-2 py-0.5 text-[10px] text-white">
                          {u.role}
                        </span>
                      </p>
                      <p className="text-[11px] text-[#6B5E53]">
                        {u.email} {u.hasQuickPin ? '· PIN rápido activo' : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleStaffActive(u.id, u.active)}
                      className={`min-h-[34px] rounded-full px-3 py-1 font-bold ${
                        u.active
                          ? 'bg-emerald-100 text-[#3D6B35]'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {u.active ? 'Activo' : 'Inactivo'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'DIAN' && (
          <div className="space-y-3 rounded-3xl border border-[#E5DDD2] bg-white p-5 shadow-sm">
            <h3 className="font-display text-xl font-bold">
              Monitor de Facturación Electrónica DIAN & Notas Crédito
            </h3>
            <div className="space-y-2">
              {invoices.map((inv) => (
                <div
                  key={inv.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#EFE8DE] bg-[#FAF6F0]/60 p-3.5 text-xs"
                >
                  <div>
                    <p className="font-bold">
                      {inv.docType} · {inv.invoiceNumber || 'En cola'} — {inv.customerName} (
                      {inv.customerDocNumber})
                    </p>
                    <p className="text-[11px] text-[#6B5E53]">
                      Estado: <strong>{inv.dianStatus}</strong> · Total:{' '}
                      <span className="font-mono font-bold">{formatCop(inv.totalCop)}</span>
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {inv.dianStatus === 'DIAN_PENDING_RETRY' && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await apiFetch(`/api/billing/staff/${inv.id}/retry`, {
                              method: 'POST',
                              staffToken: token,
                            });
                            setMsg('Reintento DIAN enviado.');
                            await loadAll();
                          } catch (err) {
                            setErrMsg(
                              err instanceof Error ? err.message : 'Error reintentando envío DIAN',
                            );
                          }
                        }}
                        className="inline-flex min-h-[38px] touch-manipulation items-center gap-1 rounded-full bg-[#D97706] px-3 py-1.5 font-bold text-white"
                      >
                        <RefreshCw className="h-3.5 w-3.5" /> Reintentar DIAN
                      </button>
                    )}
                    {inv.docType !== 'CREDIT_NOTE' && (
                      <button
                        type="button"
                        onClick={async () => {
                          const reason = window.prompt(
                            `Motivo obligatorio para emitir Nota Crédito sobre ${inv.invoiceNumber || inv.id}:`,
                            'Anulación administrativa de comprobante',
                          );
                          if (!reason || reason.trim().length < 5) return;
                          try {
                            await apiFetch(`/api/billing/staff/${inv.id}/credit-note`, {
                              method: 'POST',
                              staffToken: token,
                              body: JSON.stringify({
                                reason: reason.trim(),
                              }),
                            });
                            setMsg('Nota Crédito enviada a DIAN.');
                            await loadAll();
                          } catch (err) {
                            setErrMsg(
                              err instanceof Error
                                ? err.message
                                : 'No se pudo emitir la Nota Crédito',
                            );
                          }
                        }}
                        className="min-h-[38px] touch-manipulation rounded-full bg-rose-600 px-3 py-1.5 font-bold text-white"
                      >
                        Nota Crédito
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'GATEWAY' && (
          <div className="grid gap-5 lg:grid-cols-2">
            <form
              onSubmit={handleSaveWompiConfig}
              className="space-y-4 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display flex items-center gap-2 text-2xl font-bold">
                    <ShieldCheck className="h-5 w-5 text-[#A63A14]" /> Pasarela Wompi Colombia
                  </h3>
                  <p className="mt-0.5 text-[#6B5E53]">
                    Conecta tus llaves reales de Wompi (Producción o Sandbox oficial) para cobrar con
                    Nequi, Tarjetas, PSE y Daviplata.
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-[11px] font-extrabold ${
                    wompiCfg?.isRealConfigured
                      ? wompiCfg.env === 'production'
                        ? 'bg-emerald-100 text-[#3D6B35]'
                        : 'bg-sky-100 text-sky-900'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {wompiCfg?.isRealConfigured
                    ? wompiCfg.env === 'production'
                      ? 'PRODUCCIÓN ACTIVA'
                      : 'SANDBOX OFICIAL WOMPI'
                    : 'SIN LLAVES REALES'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setWompiEnv('production')}
                  className={`min-h-[44px] touch-manipulation rounded-2xl border px-3 py-2 font-bold ${
                    wompiEnv === 'production'
                      ? 'border-[#3D6B35] bg-emerald-50 text-[#3D6B35]'
                      : 'border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]'
                  }`}
                >
                  Producción (Pagos reales COP)
                </button>
                <button
                  type="button"
                  onClick={() => setWompiEnv('sandbox')}
                  className={`min-h-[44px] touch-manipulation rounded-2xl border px-3 py-2 font-bold ${
                    wompiEnv === 'sandbox'
                      ? 'border-sky-600 bg-sky-50 text-sky-900'
                      : 'border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]'
                  }`}
                >
                  Sandbox Wompi (Pruebas)
                </button>
              </div>

              <div>
                <label className="font-bold text-[#574B40]">
                  Llave Pública ({wompiEnv === 'production' ? 'pub_prod_...' : 'pub_test_...'}) *
                </label>
                <input
                  required
                  value={wompiPublicKey}
                  onChange={(e) => setWompiPublicKey(e.target.value)}
                  placeholder={
                    wompiEnv === 'production' ? 'pub_prod_xxxxxxxxxxxx' : 'pub_test_xxxxxxxxxxxx'
                  }
                  className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 font-mono"
                />
              </div>

              <div>
                <label className="font-bold text-[#574B40]">
                  Llave Privada ({wompiEnv === 'production' ? 'prv_prod_...' : 'prv_test_...'}) *
                </label>
                <input
                  type="password"
                  value={wompiPrivateKey}
                  onChange={(e) => setWompiPrivateKey(e.target.value)}
                  placeholder={
                    wompiCfg?.hasPrivateKey
                      ? `Guardada: ${wompiCfg.privateKeyPreview} (deja vacío para conservar)`
                      : wompiEnv === 'production'
                        ? 'prv_prod_xxxxxxxxxxxx'
                        : 'prv_test_xxxxxxxxxxxx'
                  }
                  className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 font-mono"
                />
              </div>

              <div>
                <label className="font-bold text-[#574B40]">
                  Secreto de Integridad (
                  {wompiEnv === 'production' ? 'prod_integrity_...' : 'test_integrity_...'}) *
                </label>
                <input
                  type="password"
                  required={!wompiCfg?.hasIntegritySecret}
                  value={wompiIntegritySecret}
                  onChange={(e) => setWompiIntegritySecret(e.target.value)}
                  placeholder={
                    wompiCfg?.hasIntegritySecret
                      ? `Guardado: ${wompiCfg.integritySecretPreview} (deja vacío para conservar)`
                      : 'prod_integrity_xxxxxxxxxxxx'
                  }
                  className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 font-mono"
                />
              </div>

              <div>
                <label className="font-bold text-[#574B40]">
                  Secreto de Eventos / Webhooks (opcional en pruebas locales)
                </label>
                <input
                  type="password"
                  value={wompiEventsSecret}
                  onChange={(e) => setWompiEventsSecret(e.target.value)}
                  placeholder={
                    wompiCfg?.hasEventsSecret
                      ? `Guardado: ${wompiCfg.eventsSecretPreview} (deja vacío para conservar)`
                      : 'prod_events_xxxxxxxxxxxx'
                  }
                  className="mt-1 w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2.5 font-mono"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={wompiBusy}
                  className="min-h-[44px] flex-1 touch-manipulation rounded-full bg-[#3D6B35] px-5 py-2.5 font-bold text-white shadow hover:bg-[#31572A] disabled:opacity-50"
                >
                  {wompiBusy ? 'Verificando...' : 'Guardar y Probar con Wompi'}
                </button>
                <button
                  type="button"
                  disabled={wompiBusy}
                  onClick={() => void handleTestWompi()}
                  className="min-h-[44px] touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-4 py-2.5 font-bold text-[#1C1612]"
                >
                  Probar Conexión
                </button>
              </div>
            </form>

            <div className="space-y-4 rounded-3xl border border-[#E5DDD2] bg-white p-5 text-xs shadow-sm">
              <h4 className="font-display text-xl font-bold">
                Estado en Vivo & Guía para Probar Contigo Mismo
              </h4>

              {wompiConn && (
                <div
                  className={`rounded-2xl border p-4 space-y-1.5 ${
                    wompiConn.connected
                      ? 'border-emerald-200 bg-emerald-50 text-[#3D6B35]'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  <p className="flex items-center gap-1.5 font-extrabold">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    {wompiConn.message}
                  </p>
                  {wompiConn.merchantName && (
                    <p>
                      Comercio en Wompi: <strong>{wompiConn.merchantName}</strong>
                    </p>
                  )}
                  {wompiConn.acceptedPaymentMethods.length > 0 && (
                    <p>
                      Métodos habilitados:{' '}
                      <strong>{wompiConn.acceptedPaymentMethods.join(', ')}</strong>
                    </p>
                  )}
                </div>
              )}

              <div className="space-y-2 rounded-2xl border border-[#EFE8DE] bg-[#FAF6F0] p-4 leading-relaxed text-[#574B40]">
                <p className="font-bold text-[#1C1612]">
                  1. ¿Dónde obtengo las llaves en Wompi?
                </p>
                <p>
                  Ingresa a <strong>comercios.wompi.co</strong> → menú{' '}
                  <strong>Desarrollo / Llaves Técnicas</strong>. Ahí encontrarás la{' '}
                  <em>Llave Pública</em>, <em>Llave Privada</em>, <em>Secreto de Integridad</em> y{' '}
                  <em>Secreto de Eventos</em> (para Producción o Sandbox).
                </p>
                <p className="pt-1 font-bold text-[#1C1612]">
                  2. ¿Funciona en red local sin hosting todavía?
                </p>
                <p>
                  Sí: el Widget oficial de Wompi se abre sobre tu navegador (PC o celular) y cuando
                  terminas el pago, nuestro backend consulta directamente la API HTTPS de Wompi (
                  <code className="font-mono">{wompiCfg?.apiBaseUrl}/transactions</code>) usando tu{' '}
                  <em>Llave Privada</em> para aprobar y cerrar la mesa al instante.
                </p>
                <p className="pt-1 font-bold text-[#1C1612]">
                  3. Nota para pagos reales (Producción)
                </p>
                <p>
                  Wompi Producción exige monto mínimo de <strong>$1.500 COP</strong> por transacción
                  electrónica (Nequi, Tarjeta, PSE o Bancolombia). Para pruebas automáticas en
                  producción pública, configura también la URL de eventos:{' '}
                  <code className="font-mono break-all">
                    https://TU-DOMINIO/api/payments/webhooks/wompi
                  </code>
                  .
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
