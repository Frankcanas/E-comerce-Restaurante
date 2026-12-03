'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import {
  BellRing,
  CheckCircle2,
  Clock,
  CreditCard,
  Flame,
  KeyRound,
  Lock,
  Minus,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Sparkles,
  Trash2,
  Users,
  Utensils,
} from 'lucide-react';
import {
  calculateColombianBillSummary,
  calculateVoluntaryTipCop,
  CONSUMIDOR_FINAL_DOC,
  CONSUMIDOR_FINAL_NAME,
  formatCop,
  SOCKET_EVENTS,
  splitAmountEquallyCop,
  TIP_LEGAL_NOTICE_CO,
  type AssistanceType,
  type PaymentMethod,
  type SplitMode,
  type TaxType,
} from '@gastro-qr/shared';
import {
  ApiError,
  apiFetch,
  DEFAULT_BRANCH_ID,
  DEFAULT_RESTAURANT_ID,
  getStoredGuestAuth,
  saveStoredGuestAuth,
} from '@/lib/api';
import { useSocketRoom } from '@/lib/useSocketRoom';
import { resolveDishImage } from '@/lib/dishImages';
import { ThermalReceiptModal } from '@/components/ThermalReceiptModal';

interface MenuItemView {
  id: string;
  categoryId: string;
  name: string;
  description: string;
  priceCop: number;
  taxType: string;
  taxIncluded: boolean;
  station: string;
  allergens: string[];
  modifiers: Array<{
    name: string;
    required: boolean;
    options: Array<{ name: string; extraPriceCop: number }>;
  }>;
  imageUrl?: string;
  isAvailable: boolean;
  stockQuantity: number | null;
  estimatedRangeLabel: string;
}

interface CartState {
  version: number;
  items: Array<{
    cartItemId: string;
    menuItemId: string;
    itemName: string;
    participantAlias: string;
    quantity: number;
    unitPriceCop: number;
    modifiersTotalCop: number;
    modifiers: Array<{ groupName: string; optionName: string; extraPriceCop: number }>;
    notes?: string;
  }>;
  subtotalCop: number;
}

interface SessionSummary {
  id: string;
  status: string;
  subtotalBaseCop: number;
  discountCop: number;
  discountCode: string | null;
  impoconsumoCop: number;
  vatCop: number;
  tipCop: number;
  totalCop: number;
  paidCop: number;
  balanceCop: number;
  availableToPayCop: number;
  table: { id: string; number: string; zone: string };
  rounds: Array<{
    id: string;
    roundNumber: number;
    createdAt: string;
    status: 'RECEIVED' | 'PREPARING' | 'READY' | 'DELIVERED' | 'CANCELLED';
    itemsCount: number;
    activeCount: number;
    readyCount: number;
    deliveredCount: number;
    estimatedMinMinutes: number;
    estimatedMaxMinutes: number;
    estimatedRangeLabel: string;
    estimatedReadyAt: string;
    completedAt: string | null;
  }>;
  items: Array<{
    id: string;
    orderRoundId: string;
    itemName: string;
    participantAlias: string;
    station: string;
    quantity: number;
    unitPriceCop: number;
    modifiersTotalCop: number;
    status: string;
    isComplimentary: boolean;
    isPaid?: boolean;
    taxType?: TaxType;
    taxIncluded?: boolean;
    createdAt: string;
    readyAt: string | null;
    deliveredAt: string | null;
    prepTimeTargetMin: number;
    estimatedMinMinutes: number;
    estimatedMaxMinutes: number;
    estimatedRangeLabel: string;
  }>;
  serverNowIso?: string;
  wompiConfigured?: boolean;
  wompiEnv?: 'sandbox' | 'production';
  receiptToken?: string;
  desiredDocType?: string;
  desiredCustomerDocType?: string;
  desiredCustomerDocNumber?: string;
  desiredCustomerName?: string;
  desiredCustomerEmail?: string | null;
  payments: Array<{
    id: string;
    method: string;
    amountCop: number;
    tipCop: number;
    status: string;
    providerReference?: string | null;
  }>;
  invoices: Array<{
    id: string;
    docType: string;
    dianStatus: string;
    invoiceNumber: string | null;
    cufeCude: string | null;
  }>;
}

interface WompiCheckoutPayload {
  env: 'sandbox' | 'production';
  configured: boolean;
  hasPrivateKey: boolean;
  publicKey: string;
  currency: 'COP';
  amountInCents: number;
  reference: string;
  signatureIntegrity: string;
  redirectUrl?: string;
  checkoutUrl: string;
  customerEmail?: string;
  customerName?: string;
}

interface WompiWidgetInstance {
  open: (cb: (result: { transaction?: { id?: string; status?: string } }) => void) => void;
}

declare global {
  interface Window {
    WidgetCheckout?: new (config: Record<string, unknown>) => WompiWidgetInstance;
  }
}

function loadWompiWidgetScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.WidgetCheckout) return Promise.resolve(true);
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.wompi.co/widget.js"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.WidgetCheckout)));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.wompi.co/widget.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.WidgetCheckout));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

function formatElapsedMs(diffMs: number): string {
  const safeSec = Math.max(0, Math.floor(diffMs / 1000));
  const hrs = Math.floor(safeSec / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function computeRoundProgress(
  round: { createdAt: string; completedAt: string | null; estimatedMaxMinutes: number },
  effectiveNowMs: number,
) {
  const startMs = Date.parse(round.createdAt);
  const doneMs = round.completedAt ? Date.parse(round.completedAt) : null;
  const elapsedMs = Math.max(0, (doneMs ?? effectiveNowMs) - startMs);
  const remainingMin = Math.max(
    0,
    Math.ceil((round.estimatedMaxMinutes * 60_000 - elapsedMs) / 60_000),
  );
  const progressPct = Math.min(
    100,
    Math.max(6, Math.round((elapsedMs / Math.max(1, round.estimatedMaxMinutes * 60_000)) * 100)),
  );
  return { elapsedMs, remainingMin, progressPct };
}

function InvoicePreferenceForm({
  docType,
  setDocType,
  customerDocType,
  setCustomerDocType,
  customerDocNumber,
  setCustomerDocNumber,
  customerName,
  setCustomerName,
  customerEmail,
  setCustomerEmail,
  fiscalSavedMsg,
  busyAction,
  submitLabel,
  onSubmit,
  compact = false,
}: {
  docType: 'ELECTRONIC_POS' | 'FEV';
  setDocType: (v: 'ELECTRONIC_POS' | 'FEV') => void;
  customerDocType: 'CONSUMIDOR_FINAL' | 'CC' | 'NIT' | 'CE' | 'PASAPORTE';
  setCustomerDocType: (v: 'CONSUMIDOR_FINAL' | 'CC' | 'NIT' | 'CE' | 'PASAPORTE') => void;
  customerDocNumber: string;
  setCustomerDocNumber: (v: string) => void;
  customerName: string;
  setCustomerName: (v: string) => void;
  customerEmail: string;
  setCustomerEmail: (v: string) => void;
  fiscalSavedMsg: string | null;
  busyAction: boolean;
  submitLabel: string;
  onSubmit: (e: React.FormEvent) => void;
  compact?: boolean;
}) {
  const inputBg = compact ? 'bg-white' : 'bg-[#FAF6F0]/40';
  return (
    <form
      onSubmit={onSubmit}
      className={
        compact
          ? 'space-y-2.5 rounded-2xl border border-[#EFE8DE] bg-[#FAF6F0] p-4 text-left text-xs'
          : 'space-y-3 border-t border-[#EFE8DE] pt-2'
      }
    >
      <div className="grid gap-2.5 sm:grid-cols-2 text-xs">
        <select
          value={docType}
          onChange={(e) => setDocType(e.target.value as 'ELECTRONIC_POS' | 'FEV')}
          className={`rounded-xl border border-[#DDD3C5] ${inputBg} px-3 py-2`}
        >
          <option value="ELECTRONIC_POS">Doc. Equivalente POS</option>
          <option value="FEV">Factura Electrónica (FEV)</option>
        </select>
        <select
          value={customerDocType}
          onChange={(e) =>
            setCustomerDocType(
              e.target.value as 'CONSUMIDOR_FINAL' | 'CC' | 'NIT' | 'CE' | 'PASAPORTE',
            )
          }
          className={`rounded-xl border border-[#DDD3C5] ${inputBg} px-3 py-2`}
        >
          <option value="CONSUMIDOR_FINAL">Consumidor Final</option>
          <option value="CC">Cédula (CC)</option>
          <option value="NIT">NIT</option>
          <option value="CE">Cédula Extranjería</option>
          <option value="PASAPORTE">Pasaporte</option>
        </select>
        <input
          value={customerDocNumber}
          onChange={(e) => setCustomerDocNumber(e.target.value)}
          placeholder="Cédula / NIT"
          className={`rounded-xl border border-[#DDD3C5] ${inputBg} px-3 py-2`}
        />
        <input
          value={customerName}
          onChange={(e) => setCustomerName(e.target.value)}
          placeholder="Nombre o Razón Social"
          className={`rounded-xl border border-[#DDD3C5] ${inputBg} px-3 py-2`}
        />
      </div>
      <input
        type="email"
        value={customerEmail}
        onChange={(e) => setCustomerEmail(e.target.value)}
        placeholder="Tu correo electrónico para enviarte la factura"
        className={`w-full rounded-xl border border-[#DDD3C5] ${inputBg} px-3.5 py-2.5 text-xs`}
      />
      {fiscalSavedMsg && <p className="text-xs font-semibold text-[#3D6B35]">{fiscalSavedMsg}</p>}
      <button
        type="submit"
        disabled={busyAction}
        className="min-h-[42px] w-full touch-manipulation rounded-full bg-[#1C1612] py-2.5 text-xs font-bold text-white"
      >
        {submitLabel}
      </button>
    </form>
  );
}

const ORDER_STEP_LABELS: Record<string, { step: number; label: string }> = {
  RECEIVED: { step: 1, label: 'Recibido en cocina' },
  PREPARING: { step: 2, label: 'Al fuego' },
  READY: { step: 3, label: 'Listo para servir' },
  DELIVERED: { step: 4, label: 'Entregado' },
  CANCELLED: { step: 0, label: 'Anulado' },
};

export default function GuestQrPage() {
  const { codeToken } = useParams<{ codeToken: string }>();

  const [resolved, setResolved] = useState<{
    restaurant: { id: string; name: string; defaultTaxIncluded: boolean };
    branch: { id: string; name: string; requireSessionPin: boolean };
    table: { id: string; number: string; zone: string; capacity: number; status: string };
    activeSessions?: Array<{
      id: string;
      sessionLabel: string;
      status: string;
      requirePinApproval: boolean;
      pinApproved: boolean;
    }>;
  } | null>(null);

  const [guestAuth, setGuestAuth] = useState<{
    guestToken: string;
    receiptToken?: string;
    sessionId: string;
    alias: string;
  } | null>(null);
  const authPromiseRef = useRef<Promise<typeof guestAuth> | null>(null);

  const [guestAlias, setGuestAlias] = useState('');
  const [visitPinInput, setVisitPinInput] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [checkingSession, setCheckingSession] = useState(true);
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pendingClaim, setPendingClaim] = useState<{
    sessionId: string;
    claimSecret: string;
    message: string;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [assistBusy, setAssistBusy] = useState<AssistanceType | null>(null);

  const [activeTab, setActiveTab] = useState<'MENU' | 'ACCOUNT'>('MENU');
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [items, setItems] = useState<MenuItemView[]>([]);
  const [promotions, setPromotions] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [excludeAllergen, setExcludeAllergen] = useState<string>('');

  const [cart, setCart] = useState<CartState>({ version: 0, items: [], subtotalCop: 0 });
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [customizingItem, setCustomizingItem] = useState<MenuItemView | null>(null);
  const [modalQty, setModalQty] = useState(1);
  const [modalQtyDraft, setModalQtyDraft] = useState('1');
  const [cartQtyDrafts, setCartQtyDrafts] = useState<Record<string, string>>({});
  const [selectedMods, setSelectedMods] = useState<
    Record<string, { optionName: string; extraPriceCop: number }>
  >({});
  const [itemNotes, setItemNotes] = useState('');

  const [sessionSummary, setSessionSummary] = useState<SessionSummary | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [couponCode, setCouponCode] = useState('');
  const [splitMode, setSplitMode] = useState<SplitMode>('FULL');
  const [splitParts, setSplitParts] = useState(2);
  const [partialAmountCop, setPartialAmountCop] = useState(30000);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [tipMode, setTipMode] = useState<'0' | '10' | 'CUSTOM'>('0');
  const [customTipCop, setCustomTipCop] = useState(0);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [pendingDigitalTx, setPendingDigitalTx] = useState<{
    id: string;
    amountCop: number;
    tipCop: number;
    checkout?: WompiCheckoutPayload;
  } | null>(null);
  const [wompiVerifying, setWompiVerifying] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);

  // Factura opcional por correo al final
  const [wantElectronicInvoice, setWantElectronicInvoice] = useState(false);
  const [docType, setDocType] = useState<'ELECTRONIC_POS' | 'FEV'>('ELECTRONIC_POS');
  const [customerDocType, setCustomerDocType] = useState<
    'CONSUMIDOR_FINAL' | 'CC' | 'NIT' | 'CE' | 'PASAPORTE'
  >('CONSUMIDOR_FINAL');
  const [customerDocNumber, setCustomerDocNumber] = useState(CONSUMIDOR_FINAL_DOC);
  const [customerName, setCustomerName] = useState(CONSUMIDOR_FINAL_NAME);
  const [customerEmail, setCustomerEmail] = useState('');
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [closedSessionId, setClosedSessionId] = useState<string | null>(null);
  const [closedReceiptToken, setClosedReceiptToken] = useState<string | null>(null);
  const [fiscalSavedMsg, setFiscalSavedMsg] = useState<string | null>(null);

  const showToast = useCallback((m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 4000);
  }, []);

  const loadSessionAndCart = useCallback(
    async (token: string) => {
      try {
        const [cartData, summaryData] = await Promise.all([
          apiFetch<CartState>('/api/cart', { guestToken: token }),
          apiFetch<SessionSummary>('/api/sessions/guest/me', { guestToken: token }),
        ]);
        setCart(cartData);
        setSessionSummary(summaryData);
        setPendingDigitalTx((prev) => {
          if (!prev) return null;
          const liveTx = summaryData.payments.find((p) => p.id === prev.id);
          if (!liveTx || liveTx.status !== 'VERIFYING') return null;
          return prev;
        });
        if (summaryData.serverNowIso) {
          const parsedServer = Date.parse(summaryData.serverNowIso);
          if (!Number.isNaN(parsedServer)) {
            setServerClockOffsetMs(parsedServer - Date.now());
          }
        }
      } catch (err) {
        const stored = getStoredGuestAuth(codeToken);
        const errMessage = err instanceof ApiError ? err.message : '';
        const wasCancelledEmpty = /eliminada|liberada/i.test(errMessage);
        if (
          err instanceof ApiError &&
          err.status === 401 &&
          stored?.sessionId &&
          stored?.receiptToken &&
          !wasCancelledEmpty &&
          /cerrada|activa/i.test(errMessage)
        ) {
          setPendingDigitalTx(null);
          setClosedSessionId(stored.sessionId);
          setClosedReceiptToken(stored.receiptToken);
        } else if (wasCancelledEmpty) {
          setPendingDigitalTx(null);
          showToast('Tu mesa fue liberada por recepción.');
        }
        saveStoredGuestAuth(codeToken, null);
        setGuestAuth(null);
      }
    },
    [codeToken],
  );

  useEffect(() => {
    if (!sessionSummary?.rounds?.length) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [sessionSummary?.rounds?.length]);

  const ensureGuestSession = useCallback(async () => {
    if (guestAuth) return guestAuth;
    if (authPromiseRef.current) return authPromiseRef.current;

    const promise = (async () => {
      const stored = getStoredGuestAuth(codeToken);
      if (stored) {
        try {
          await apiFetch('/api/sessions/guest/me', { guestToken: stored.guestToken });
          setGuestAuth(stored);
          setGuestAlias(stored.alias);
          return stored;
        } catch {
          saveStoredGuestAuth(codeToken, null);
        }
      }
      return null;
    })();

    authPromiseRef.current = promise;
    try {
      return await promise;
    } finally {
      authPromiseRef.current = null;
    }
  }, [codeToken, guestAuth]);

  const loadInitial = useCallback(async () => {
    setCheckingSession(true);
    try {
      setLoadError(null);
      const info = await apiFetch<typeof resolved>(`/api/sessions/resolve-qr/${codeToken}`);
      setResolved(info);
      if (info) {
        const menuRes = await apiFetch<{
          categories: Array<{ id: string; name: string }>;
          items: MenuItemView[];
          activePromotions: Array<{ id: string; name: string }>;
        }>(`/api/menu/public?restaurantId=${info.restaurant.id}&branchId=${info.branch.id}`);
        setCategories(menuRes.categories);
        setItems(menuRes.items);
        setPromotions(menuRes.activePromotions);
      }
      const session = await ensureGuestSession();
      if (session) {
        await loadSessionAndCart(session.guestToken);
      }
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'No pudimos conectar con el restaurante. Verifica tu conexión.',
      );
    } finally {
      setCheckingSession(false);
    }
  }, [codeToken, ensureGuestSession, loadSessionAndCart]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.sessionStorage.getItem(`gastro_pending_${codeToken}`);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          sessionId: string;
          claimSecret: string;
          message: string;
          alias?: string;
        };
        if (parsed.sessionId && parsed.claimSecret) {
          setPendingClaim({
            sessionId: parsed.sessionId,
            claimSecret: parsed.claimSecret,
            message: parsed.message,
          });
          if (parsed.alias) setGuestAlias(parsed.alias);
        }
      }
    } catch {
      // ignorar
    }
  }, [codeToken]);

  const handleGuestPinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanAlias = guestAlias.trim();
    const cleanPin = visitPinInput.trim();
    const pinRequired = resolved?.branch.requireSessionPin !== false;
    if (!cleanAlias) {
      setPinError('Ingresa tu nombre para identificarte en la mesa.');
      return;
    }
    if (pinRequired && !/^\d{4}$/.test(cleanPin)) {
      setPinError('Ingresa el PIN de 4 dígitos entregado en tu mesa.');
      return;
    }

    setPinSubmitting(true);
    setPinError(null);
    try {
      const res = await apiFetch<{
        validated: boolean;
        guestToken?: string;
        receiptToken?: string;
        sessionId: string;
        alias?: string;
        message?: string;
      }>('/api/sessions/guest-enter', {
        method: 'POST',
        body: JSON.stringify({
          codeToken,
          ...(cleanPin ? { visitPin: cleanPin } : {}),
          alias: cleanAlias,
          sessionId: selectedSessionId || pendingClaim?.sessionId || undefined,
        }),
      });

      if (res.validated && res.guestToken) {
        const next = {
          guestToken: res.guestToken,
          receiptToken: res.receiptToken,
          sessionId: res.sessionId,
          alias: res.alias || cleanAlias,
        };
        saveStoredGuestAuth(codeToken, next);
        if (typeof window !== 'undefined') {
          window.sessionStorage.removeItem(`gastro_pending_${codeToken}`);
        }
        setClosedSessionId(null);
        setClosedReceiptToken(null);
        setGuestAuth(next);
        setGuestAlias(next.alias);
        setPendingClaim(null);
        await loadSessionAndCart(next.guestToken);
        showToast(`¡Bienvenido, ${next.alias}!`);
      } else {
        setPinError(res.message || 'PIN incorrecto. Verifica con el mesero o Recepción.');
      }
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'PIN de mesa incorrecto.');
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleRequestPinApproval = async () => {
    const cleanAlias = guestAlias.trim();
    if (!cleanAlias) {
      setPinError('Primero escribe tu nombre para enviar la solicitud a Recepción.');
      return;
    }
    setPinSubmitting(true);
    setPinError(null);
    try {
      const res = await apiFetch<{
        validated: boolean;
        pendingReceptionApproval?: boolean;
        requiresPin?: boolean;
        guestToken?: string;
        receiptToken?: string;
        sessionId: string;
        claimSecret?: string;
        alias?: string;
        message?: string;
      }>('/api/sessions/guest-enter', {
        method: 'POST',
        body: JSON.stringify({
          codeToken,
          alias: cleanAlias,
          sessionId: selectedSessionId || undefined,
        }),
      });

      if (res.validated && res.guestToken) {
        const next = {
          guestToken: res.guestToken,
          receiptToken: res.receiptToken,
          sessionId: res.sessionId,
          alias: res.alias || cleanAlias,
        };
        saveStoredGuestAuth(codeToken, next);
        setGuestAuth(next);
        setGuestAlias(next.alias);
        await loadSessionAndCart(next.guestToken);
      } else if (res.pendingReceptionApproval && res.claimSecret) {
        const claimObj = {
          sessionId: res.sessionId,
          claimSecret: res.claimSecret,
          message:
            res.message ||
            'Solicitud enviada a Recepción. Pide el PIN de 4 dígitos al mesero o espera aprobación.',
        };
        setPendingClaim(claimObj);
        if (typeof window !== 'undefined') {
          window.sessionStorage.setItem(
            `gastro_pending_${codeToken}`,
            JSON.stringify({ ...claimObj, alias: cleanAlias }),
          );
        }
        const refreshed = await apiFetch<typeof resolved>(`/api/sessions/resolve-qr/${codeToken}`);
        setResolved(refreshed);
      } else {
        setPinError(
          res.message ||
            'Esta mesa ya está abierta. Pide el PIN de 4 dígitos al mesero o en Recepción.',
        );
      }
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'No se pudo solicitar el PIN.');
    } finally {
      setPinSubmitting(false);
    }
  };

  useEffect(() => {
    if (!pendingClaim || guestAuth) return;
    const id = setInterval(async () => {
      try {
        const res = await apiFetch<{
          validated: boolean;
          guestToken?: string;
          receiptToken?: string;
          sessionId?: string;
          alias?: string;
        }>('/api/sessions/guest-claim-approved', {
          method: 'POST',
          body: JSON.stringify({
            sessionId: pendingClaim.sessionId,
            claimSecret: pendingClaim.claimSecret,
            alias: guestAlias.trim() || 'Invitado',
          }),
        });
        if (res.validated && res.guestToken && res.sessionId) {
          const next = {
            guestToken: res.guestToken,
            receiptToken: res.receiptToken,
            sessionId: res.sessionId,
            alias: res.alias || guestAlias.trim() || 'Invitado',
          };
          saveStoredGuestAuth(codeToken, next);
          if (typeof window !== 'undefined') {
            window.sessionStorage.removeItem(`gastro_pending_${codeToken}`);
          }
          setGuestAuth(next);
          setGuestAlias(next.alias);
          setPendingClaim(null);
          await loadSessionAndCart(next.guestToken);
          showToast('¡Mesa aprobada por Recepción!');
        }
      } catch {
        // Ignorar errores transitorios mientras espera aprobación
      }
    }, 3000);
    return () => clearInterval(id);
  }, [pendingClaim, guestAuth, guestAlias, codeToken, loadSessionAndCart, showToast]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const handleFallbackPoll = useCallback(() => {
    if (guestAuth) {
      void loadSessionAndCart(guestAuth.guestToken);
    }
  }, [guestAuth, loadSessionAndCart]);

  const { socket } = useSocketRoom({
    restaurantId: resolved?.restaurant.id ?? DEFAULT_RESTAURANT_ID,
    branchId: resolved?.branch.id ?? DEFAULT_BRANCH_ID,
    channel: 'session',
    sessionId: guestAuth?.sessionId ?? null,
    token: guestAuth?.guestToken ?? null,
    enabled: Boolean(guestAuth?.sessionId && guestAuth?.guestToken),
    onFallbackPoll: handleFallbackPoll,
  });

  useEffect(() => {
    if (!socket || !guestAuth) return;
    const onCart = (next: CartState) => setCart(next);
    const onRound = () => {
      void loadSessionAndCart(guestAuth.guestToken);
      showToast('¡Comanda recibida en Cocina y Barra!');
    };
    const onItemStatus = () => void loadSessionAndCart(guestAuth.guestToken);
    const onPayment = (p: { settled?: boolean; cancelled?: boolean; receiptToken?: string }) => {
      if (p.cancelled) {
        setPendingDigitalTx(null);
        saveStoredGuestAuth(codeToken, null);
        setGuestAuth(null);
        setSessionSummary(null);
        setCart({ version: 0, items: [], subtotalCop: 0 });
        void loadInitial();
        showToast('Tu cuenta fue liberada por recepción.');
        return;
      }
      if (p.settled) {
        setPendingDigitalTx(null);
        setClosedSessionId(guestAuth.sessionId);
        setClosedReceiptToken(
          p.receiptToken || sessionSummary?.receiptToken || guestAuth.receiptToken || null,
        );
        saveStoredGuestAuth(codeToken, null);
        setGuestAuth(null);
        showToast(
          `¡Cuenta liquidada! Gracias por elegir ${resolved?.restaurant.name || 'nuestro restaurante'}.`,
        );
        return;
      }
      void loadSessionAndCart(guestAuth.guestToken);
    };
    const onMenu = (p: { menuItemId: string; isAvailable: boolean; stockQuantity: number | null }) => {
      setItems((prev) =>
        prev.map((it) =>
          it.id === p.menuItemId
            ? { ...it, isAvailable: p.isAvailable, stockQuantity: p.stockQuantity }
            : it,
        ),
      );
      setCustomizingItem((prev) => {
        if (!prev || prev.id !== p.menuItemId) return prev;
        if (!p.isAvailable) {
          showToast(`"${prev.name}" acaba de agotarse en cocina.`);
          return null;
        }
        return { ...prev, isAvailable: p.isAvailable, stockQuantity: p.stockQuantity };
      });
    };

    socket.on(SOCKET_EVENTS.CART_UPDATED, onCart);
    socket.on(SOCKET_EVENTS.ORDER_ROUND_CREATED, onRound);
    socket.on(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, onItemStatus);
    socket.on(SOCKET_EVENTS.PAYMENT_UPDATED, onPayment);
    socket.on(SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, onMenu);

    return () => {
      socket.off(SOCKET_EVENTS.CART_UPDATED, onCart);
      socket.off(SOCKET_EVENTS.ORDER_ROUND_CREATED, onRound);
      socket.off(SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, onItemStatus);
      socket.off(SOCKET_EVENTS.PAYMENT_UPDATED, onPayment);
      socket.off(SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, onMenu);
    };
  }, [socket, guestAuth, loadSessionAndCart, showToast]);

  const mutateCart = async (payload: Record<string, unknown>) => {
    setBusyAction(true);
    try {
      const activeAuth = await ensureGuestSession();
      if (!activeAuth) {
        showToast('No fue posible abrir la sesión de mesa. Intenta recargar.');
        return;
      }
      const updated = await apiFetch<CartState>('/api/cart/mutate', {
        method: 'POST',
        guestToken: activeAuth.guestToken,
        body: JSON.stringify({
          ...payload,
          expectedVersion: cart.version,
          participantAlias: guestAlias.trim() || activeAuth.alias,
        }),
      });
      setCart(updated);
      if (payload.action === 'ADD') {
        showToast('Agregado a tu pedido');
      }
    } catch (err: any) {
      if (err?.status === 409 && err?.details?.currentCart) {
        setCart(err.details.currentCart);
        showToast('Carrito sincronizado. Toca nuevamente.');
      } else {
        showToast(err instanceof Error ? err.message : 'Error actualizando pedido');
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmRound = async () => {
    setBusyAction(true);
    try {
      const activeAuth = await ensureGuestSession();
      if (!activeAuth || cart.items.length === 0) return;
      await apiFetch('/api/orders/confirm-round', {
        method: 'POST',
        guestToken: activeAuth.guestToken,
        body: JSON.stringify({
          expectedCartVersion: cart.version,
          idempotencyKey: `round-${activeAuth.sessionId}-${Date.now()}`,
        }),
      });
      setCartDrawerOpen(false);
      setActiveTab('ACCOUNT');
      await loadSessionAndCart(activeAuth.guestToken);
      showToast('¡Pedido enviado directo a cocina y barra!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error enviando comanda');
    } finally {
      setBusyAction(false);
    }
  };

  const handleAssistance = async (type: AssistanceType) => {
    setAssistBusy(type);
    try {
      const activeAuth = await ensureGuestSession();
      if (!activeAuth) {
        showToast('No fue posible conectar con tu mesa. Intenta recargar.');
        return;
      }
      await apiFetch('/api/kds/assistance', {
        method: 'POST',
        guestToken: activeAuth.guestToken,
        body: JSON.stringify({ type }),
      });
      const label =
        type === 'CALL_WAITER'
          ? 'Llamado enviado'
          : type === 'CUTLERY_NAPKINS'
            ? 'Solicitud de cubiertos/servilletas enviada'
            : 'Solicitud de recoger platos enviada';
      showToast(`${label}. El mesero recibió tu aviso.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Espera unos segundos antes de reintentar.');
    } finally {
      setAssistBusy(null);
    }
  };

  const verifyWompiPayment = useCallback(
    async (opts: {
      transactionId?: string;
      wompiTransactionId?: string;
      reference?: string;
    }) => {
      setWompiVerifying(true);
      try {
        const activeAuth = await ensureGuestSession();
        if (!activeAuth) return;
        const res = await apiFetch<{
          ok: boolean;
          pending?: boolean;
          status: string;
          statusMessage?: string | null;
          message?: string;
          receiptToken?: string;
          session?: { id?: string; status?: string };
        }>('/api/payments/guest/verify-wompi', {
          method: 'POST',
          guestToken: activeAuth.guestToken,
          body: JSON.stringify(opts),
        });
        if (res.status === 'APPROVED') {
          setPendingDigitalTx(null);
          if (res.session?.status === 'CLOSED') {
            setClosedSessionId(res.session.id || activeAuth.sessionId);
            setClosedReceiptToken(
              res.receiptToken || sessionSummary?.receiptToken || activeAuth.receiptToken || null,
            );
            saveStoredGuestAuth(codeToken, null);
            setGuestAuth(null);
          } else {
            await loadSessionAndCart(activeAuth.guestToken);
          }
          showToast('¡Pago aprobado y conciliado en Wompi Colombia!');
        } else if (res.status === 'REJECTED') {
          await loadSessionAndCart(activeAuth.guestToken);
          setPendingDigitalTx(null);
          showToast(res.statusMessage || 'Pago rechazado en Wompi. Puedes intentar de nuevo.');
        } else {
          await loadSessionAndCart(activeAuth.guestToken);
          showToast(res.message || 'Pago en validación por Wompi...');
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Error verificando estado en Wompi');
      } finally {
        setWompiVerifying(false);
      }
    },
    [ensureGuestSession, loadSessionAndCart, showToast],
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !guestAuth) return;
    const params = new URLSearchParams(window.location.search);
    const wompiReturnId = params.get('id');
    if (!wompiReturnId) return;
    setActiveTab('ACCOUNT');
    params.delete('id');
    const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
    window.history.replaceState({}, '', nextUrl);
    void verifyWompiPayment({ wompiTransactionId: wompiReturnId });
  }, [guestAuth, verifyWompiPayment]);

  const openWompiWidget = useCallback(
    async (txId: string, wc: WompiCheckoutPayload) => {
      const loaded = await loadWompiWidgetScript();
      if (loaded && window.WidgetCheckout) {
        const checkout = new window.WidgetCheckout({
          currency: wc.currency,
          amountInCents: wc.amountInCents,
          reference: wc.reference,
          publicKey: wc.publicKey,
          signature: { integrity: wc.signatureIntegrity },
          ...(wc.redirectUrl ? { redirectUrl: wc.redirectUrl } : {}),
          ...(wc.customerEmail || wc.customerName
            ? {
                customerData: {
                  ...(wc.customerEmail ? { email: wc.customerEmail } : {}),
                  ...(wc.customerName ? { fullName: wc.customerName } : {}),
                },
              }
            : {}),
        });
        checkout.open((result) => {
          const wompiTxId = result?.transaction?.id;
          void verifyWompiPayment({
            transactionId: txId,
            wompiTransactionId: wompiTxId,
            reference: wc.reference,
          });
        });
      } else {
        window.location.href = wc.checkoutUrl;
      }
    },
    [verifyWompiPayment],
  );

  const handleCancelPendingPayment = useCallback(
    async (txId: string) => {
      setBusyAction(true);
      try {
        const activeAuth = await ensureGuestSession();
        if (!activeAuth) return;
        await apiFetch(`/api/payments/guest/cancel-pending/${txId}`, {
          method: 'POST',
          guestToken: activeAuth.guestToken,
        });
        setPendingDigitalTx(null);
        await loadSessionAndCart(activeAuth.guestToken);
        showToast('Intento de pago cancelado. Puedes elegir otro método.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'No se pudo cancelar el intento');
      } finally {
        setBusyAction(false);
      }
    },
    [ensureGuestSession, loadSessionAndCart, showToast],
  );

  const handleInitiatePayment = async () => {
    setBusyAction(true);
    try {
      const activeAuth = await ensureGuestSession();
      if (!activeAuth) return;
      const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
      const cleanEmail = customerEmail.trim();
      const res = await apiFetch<{
        transaction: { id: string; amountCop: number; tipCop: number; status: string };
        wompiCheckout?: WompiCheckoutPayload;
        message?: string;
      }>('/api/payments/guest/initiate', {
        method: 'POST',
        guestToken: activeAuth.guestToken,
        body: JSON.stringify({
          method: payMethod,
          splitMode,
          splitParts: splitMode === 'EQUAL' ? splitParts : undefined,
          selectedItemIds: splitMode === 'BY_ITEMS' ? selectedItemIds : undefined,
          partialAmountCop: splitMode === 'PARTIAL' ? partialAmountCop : undefined,
          tipPercent: tipMode === 'CUSTOM' ? undefined : Number(tipMode),
          customTipCop: tipMode === 'CUSTOM' ? customTipCop : undefined,
          couponCode: couponCode.trim() || undefined,
          idempotencyKey: `pay-${activeAuth.sessionId}-${Date.now()}`,
          redirectOrigin: origin,
          customerEmail: cleanEmail || undefined,
          customerName: guestAlias.trim() || undefined,
        }),
      });
      await loadSessionAndCart(activeAuth.guestToken);
      if (payMethod.startsWith('WOMPI_') && res.wompiCheckout) {
        setPendingDigitalTx({
          id: res.transaction.id,
          amountCop: res.transaction.amountCop,
          tipCop: res.transaction.tipCop,
          checkout: res.wompiCheckout,
        });
        if (res.wompiCheckout.configured) {
          await openWompiWidget(res.transaction.id, res.wompiCheckout);
        }
      } else {
        showToast(res.message || 'Mesero notificado para cobrar en tu mesa.');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error iniciando pago');
    } finally {
      setBusyAction(false);
    }
  };

  const handleIssueInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction(true);
    try {
      const payload = {
        docType,
        customerDocType:
          customerDocNumber.trim() === CONSUMIDOR_FINAL_DOC
            ? 'CONSUMIDOR_FINAL'
            : customerDocType === 'CONSUMIDOR_FINAL'
              ? 'CC'
              : customerDocType,
        customerDocNumber,
        customerName,
        customerEmail,
      };
      if (closedSessionId && closedReceiptToken) {
        await apiFetch(`/api/billing/guest/issue-with-receipt/${closedSessionId}`, {
          method: 'POST',
          receiptToken: closedReceiptToken,
          body: JSON.stringify(payload),
        });
        setFiscalSavedMsg('Factura electrónica generada con tus datos.');
        setReceiptModalOpen(true);
        return;
      }
      const activeAuth = await ensureGuestSession();
      if (!activeAuth) return;
      await apiFetch('/api/sessions/guest/billing-preferences', {
        method: 'POST',
        guestToken: activeAuth.guestToken,
        body: JSON.stringify(payload),
      });
      await loadSessionAndCart(activeAuth.guestToken);
      setFiscalSavedMsg(
        'Datos fiscales guardados. Al liquidar la cuenta se emitirá tu factura automáticamente.',
      );
      showToast('Datos fiscales guardados para tu factura.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error guardando datos de factura');
    } finally {
      setBusyAction(false);
    }
  };

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (selectedCategory !== 'ALL' && it.categoryId !== selectedCategory) return false;
      if (search && !it.name.toLowerCase().includes(search.toLowerCase())) return false;
      if (excludeAllergen && it.allergens.includes(excludeAllergen)) return false;
      return true;
    });
  }, [items, selectedCategory, search, excludeAllergen]);

  const totalCartCount = cart.items.reduce((acc, i) => acc + i.quantity, 0);

  const checkoutPreview = useMemo(() => {
    if (!sessionSummary) {
      return { consumptionCop: 0, tipCop: 0, totalCop: 0 };
    }
    let consumptionCop = sessionSummary.availableToPayCop;
    if (splitMode === 'EQUAL' && splitParts > 1) {
      consumptionCop = splitAmountEquallyCop(sessionSummary.availableToPayCop, splitParts)[0] ?? 0;
    } else if (splitMode === 'PARTIAL') {
      consumptionCop = Math.min(sessionSummary.availableToPayCop, Math.max(0, partialAmountCop || 0));
    } else if (splitMode === 'BY_ITEMS') {
      const selected = sessionSummary.items.filter(
        (it) => selectedItemIds.includes(it.id) && it.status !== 'CANCELLED' && !it.isPaid,
      );
      if (selected.length === 0) {
        consumptionCop = 0;
      } else {
        const selSummary = calculateColombianBillSummary(
          selected.map((it) => ({
            unitPriceCop: it.unitPriceCop,
            modifiersTotalCop: it.modifiersTotalCop,
            quantity: it.quantity,
            taxType: (it.taxType || 'IMPOCONSUMO_8') as TaxType,
            taxIncluded: it.taxIncluded ?? true,
            isComplimentary: it.isComplimentary,
          })),
        );
        const preDisc = sessionSummary.totalCop + sessionSummary.discountCop;
        const factor = preDisc > 0 ? sessionSummary.totalCop / preDisc : 1;
        consumptionCop = Math.min(
          sessionSummary.availableToPayCop,
          Math.round(selSummary.totalConsumptionCop * factor),
        );
      }
    }

    const baseRatio =
      sessionSummary.totalCop > 0 ? sessionSummary.subtotalBaseCop / sessionSummary.totalCop : 0.92;
    const proportionalBase = Math.round(consumptionCop * baseRatio);
    const tipCop = calculateVoluntaryTipCop(proportionalBase, {
      tipPercent: tipMode === 'CUSTOM' ? undefined : Number(tipMode),
      customTipCop: tipMode === 'CUSTOM' ? Math.max(0, customTipCop || 0) : undefined,
    });
    return {
      consumptionCop,
      tipCop,
      totalCop: consumptionCop + tipCop,
    };
  }, [
    sessionSummary,
    splitMode,
    splitParts,
    partialAmountCop,
    selectedItemIds,
    tipMode,
    customTipCop,
  ]);

  return (
    <main className="min-h-screen bg-[#FAF6F0] pb-28 text-[#1C1612]">
      {/* Header Gastronómico */}
      <header className="sticky top-0 z-30 border-b border-[#E8DFD3] bg-[#FAF6F0]/95 px-4 py-3 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Link
              href="/"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#A63A14] text-white shadow-sm"
            >
              <Flame className="h-4 w-4" />
            </Link>
            <div>
              <p className="font-display text-lg font-bold leading-none text-[#1C1612]">
                {resolved?.restaurant.name || 'La Brasa Dorada'}
              </p>
              <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#6B5E53]">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#1C1612] px-2.5 py-0.5 font-bold text-[#FAF6F0]">
                  Mesa {resolved?.table.number || '...'} · {resolved?.table.zone || ''}
                </span>
                <span>
                  {guestAuth ? `Hola, ${guestAuth.alias}` : 'Acceso protegido con PIN'}
                </span>
              </div>
            </div>
          </div>

          {guestAuth && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={assistBusy !== null}
                onClick={() => void handleAssistance('CALL_WAITER')}
                title="Llamar al mesero"
                className="inline-flex min-h-[40px] touch-manipulation items-center gap-1.5 rounded-full border border-[#E5DDD2] bg-white px-3 py-2 text-xs font-bold text-[#1C1612] shadow-xs hover:border-[#A63A14] disabled:opacity-50"
              >
                <BellRing className="h-3.5 w-3.5 text-[#A63A14]" />
                <span className="hidden sm:inline">Mesero</span>
              </button>
              <button
                type="button"
                onClick={() => setCartDrawerOpen(true)}
                className="inline-flex min-h-[40px] touch-manipulation items-center gap-2 rounded-full bg-[#A63A14] px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#8E300F]"
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                <span className="font-mono">{formatCop(cart.subtotalCop)}</span>
                {totalCartCount > 0 && (
                  <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px]">
                    {totalCartCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>

        {/* Pestañas */}
        {guestAuth && (
          <div className="mx-auto mt-3 flex max-w-4xl rounded-full border border-[#E5DDD2] bg-[#F2EBE1] p-1">
            <button
              type="button"
              onClick={() => setActiveTab('MENU')}
              className={`min-h-[38px] flex-1 touch-manipulation rounded-full py-1.5 text-xs font-bold transition ${
                activeTab === 'MENU'
                  ? 'bg-white text-[#1C1612] shadow-sm'
                  : 'text-[#6B5E53] hover:text-[#1C1612]'
              }`}
            >
              La Carta
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('ACCOUNT');
                if (guestAuth) void loadSessionAndCart(guestAuth.guestToken);
              }}
              className={`min-h-[38px] flex-1 touch-manipulation rounded-full py-1.5 text-xs font-bold transition ${
                activeTab === 'ACCOUNT'
                  ? 'bg-white text-[#1C1612] shadow-sm'
                  : 'text-[#6B5E53] hover:text-[#1C1612]'
              }`}
            >
              Mi Cuenta ·{' '}
              <span className="font-mono">{formatCop(sessionSummary?.balanceCop ?? 0)}</span>
            </button>
          </div>
        )}
      </header>

      {toast && (
        <div className="fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full border border-white/10 bg-[#1C1612] px-5 py-2.5 text-xs font-bold text-[#FAF6F0] shadow-xl">
          {toast}
        </div>
      )}

      {loadError && (
        <div className="mx-auto mt-4 max-w-4xl px-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800">
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadInitial()}
              className="rounded-full bg-rose-700 px-3.5 py-1.5 font-bold text-white"
            >
              Reintentar
            </button>
          </div>
        </div>
      )}

      {checkingSession ? (
        <div className="mx-auto mt-10 max-w-md px-4">
          <div className="rounded-3xl border border-[#E8DFD3] bg-white p-6 text-center text-xs font-semibold text-[#6B5E53] shadow-sm">
            Verificando mesa {resolved?.table.number || ''}...
          </div>
        </div>
      ) : !guestAuth && closedSessionId ? (
        <div className="mx-auto mt-8 max-w-md px-4">
          <div className="rounded-3xl border border-emerald-200 bg-white p-6 text-center shadow-xl space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-[#3D6B35]">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h1 className="font-display text-2xl font-bold text-[#1C1612]">
              ¡Cuenta Pagada y Cerrada!
            </h1>
            <p className="text-xs leading-relaxed text-[#6B5E53]">
              Gracias por visitar <strong>{resolved?.restaurant.name || 'La Brasa Dorada'}</strong>.
              Tu comprobante de consumo y factura DIAN ya están listos.
            </p>
            <div className="flex flex-col gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReceiptModalOpen(true)}
                className="inline-flex min-h-[46px] w-full touch-manipulation items-center justify-center gap-2 rounded-full bg-[#3D6B35] py-3 text-sm font-bold text-white shadow"
              >
                <Receipt className="h-4 w-4" /> Ver Comprobante / Tirilla 80mm
              </button>
              {closedReceiptToken && (
                <button
                  type="button"
                  onClick={() => setWantElectronicInvoice((v) => !v)}
                  className="min-h-[42px] w-full touch-manipulation rounded-full border border-[#DDD3C5] bg-white py-2.5 text-xs font-bold text-[#1C1612]"
                >
                  {wantElectronicInvoice
                    ? 'Ocultar Formulario FEV / NIT'
                    : 'Solicitar Factura Electrónica (NIT / Correo)'}
                </button>
              )}
              {wantElectronicInvoice && closedReceiptToken && (
                <InvoicePreferenceForm
                  compact
                  docType={docType}
                  setDocType={setDocType}
                  customerDocType={customerDocType}
                  setCustomerDocType={setCustomerDocType}
                  customerDocNumber={customerDocNumber}
                  setCustomerDocNumber={setCustomerDocNumber}
                  customerName={customerName}
                  setCustomerName={setCustomerName}
                  customerEmail={customerEmail}
                  setCustomerEmail={setCustomerEmail}
                  fiscalSavedMsg={fiscalSavedMsg}
                  busyAction={busyAction}
                  submitLabel="Emitir Factura Personalizada"
                  onSubmit={handleIssueInvoice}
                />
              )}
              <button
                type="button"
                onClick={() => {
                  setClosedSessionId(null);
                  setClosedReceiptToken(null);
                }}
                className="min-h-[42px] w-full touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] py-2.5 text-xs font-bold text-[#574B40]"
              >
                Iniciar Nueva Visita en Mesa
              </button>
            </div>
          </div>
        </div>
      ) : !guestAuth ? (
        <div className="mx-auto mt-8 max-w-md px-4">
          <div className="rounded-3xl border border-[#E5DDD2] bg-white p-6 shadow-xl space-y-5">
            <div className="text-center space-y-2">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FAF6F0] border border-[#E8DFD3] text-[#A63A14]">
                <Lock className="h-5 w-5" />
              </div>
              <h1 className="font-display text-2xl font-bold text-[#1C1612]">
                Acceso a Mesa {resolved?.table.number || ''}
              </h1>
              <p className="text-xs leading-relaxed text-[#6B5E53]">
                Ingresa tu nombre y el <strong>PIN de 4 dígitos</strong> entregado por el mesero o
                Recepción para evitar pedidos no autorizados fuera del restaurante.
              </p>
            </div>

            <form onSubmit={handleGuestPinSubmit} className="space-y-3.5">
              {(resolved?.activeSessions?.length ?? 0) > 1 && (
                <div>
                  <label className="text-xs font-bold text-[#574B40]">
                    Cuenta en la mesa (varias cuentas activas)
                  </label>
                  <select
                    value={selectedSessionId}
                    onChange={(e) => setSelectedSessionId(e.target.value)}
                    className="mt-1 min-h-[42px] w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3 py-2 text-xs font-semibold"
                  >
                    <option value="">Detectar automáticamente según mi PIN</option>
                    {resolved?.activeSessions?.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.sessionLabel}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="text-xs font-bold text-[#574B40]">Tu Nombre *</label>
                <input
                  required
                  maxLength={30}
                  value={guestAlias}
                  onChange={(e) => setGuestAlias(e.target.value)}
                  placeholder="Ej. Carlos, Sofía..."
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3.5 py-2.5 text-sm"
                />
              </div>

              {resolved?.branch.requireSessionPin !== false && (
                <div>
                  <label className="flex items-center gap-1.5 text-xs font-bold text-[#574B40]">
                    <KeyRound className="h-3.5 w-3.5 text-[#A63A14]" /> PIN de la Mesa (4 dígitos) *
                  </label>
                  <input
                    required
                    type="text"
                    inputMode="numeric"
                    pattern="\d{4}"
                    maxLength={4}
                    value={visitPinInput}
                    onChange={(e) =>
                      setVisitPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                    }
                    placeholder="••••"
                    className="mt-1 min-h-[48px] w-full rounded-xl border border-[#DDD3C5] bg-[#FAF6F0]/40 px-3.5 py-2.5 text-center font-mono text-xl font-extrabold tracking-[0.4em]"
                  />
                </div>
              )}

              {pinError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800">
                  {pinError}
                </div>
              )}

              {pendingClaim && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                  {pendingClaim.message}
                </div>
              )}

              <button
                type="submit"
                disabled={pinSubmitting}
                className="min-h-[46px] w-full touch-manipulation rounded-full bg-[#A63A14] py-3 text-sm font-bold text-white shadow hover:bg-[#8E300F] disabled:opacity-50"
              >
                {pinSubmitting ? 'Validando...' : 'Ingresar a la Mesa'}
              </button>
            </form>

            {(!resolved?.activeSessions?.some((s) => s.pinApproved) || !resolved?.activeSessions?.length) &&
              !pendingClaim && (
                <div className="border-t border-[#EFE8DE] pt-3.5 text-center space-y-2">
                  <p className="text-[11px] text-[#6B5E53]">
                    ¿Acabas de sentarte y aún no tienes el PIN?
                  </p>
                  <button
                    type="button"
                    disabled={pinSubmitting}
                    onClick={() => void handleRequestPinApproval()}
                    className="min-h-[40px] w-full touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-4 py-2 text-xs font-bold text-[#1C1612] hover:border-[#A63A14] disabled:opacity-50"
                  >
                    Solicitar PIN / Apertura en Recepción
                  </button>
                </div>
              )}
          </div>
        </div>
      ) : (
        <>
          {/* Contenido Principal */}
          <div className="mx-auto mt-5 max-w-4xl px-4 space-y-5">
            {sessionSummary &&
          sessionSummary.rounds.some(
            (r) =>
              r.status === 'RECEIVED' || r.status === 'PREPARING' || r.status === 'READY',
          ) && (
            <div className="rounded-3xl border border-[#D9C7B2] bg-[#1C1612] p-4 text-[#FAF6F0] shadow-md">
              <div className="space-y-3">
                {sessionSummary.rounds
                  .filter(
                    (r) =>
                      r.status === 'RECEIVED' ||
                      r.status === 'PREPARING' ||
                      r.status === 'READY',
                  )
                  .map((r) => {
                    const { elapsedMs, remainingMin, progressPct } = computeRoundProgress(
                      r,
                      nowMs + serverClockOffsetMs,
                    );
                    const isReady = r.status === 'READY';
                    return (
                      <div
                        key={r.id}
                        className="rounded-2xl border border-white/10 bg-white/5 p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                                isReady
                                  ? 'bg-[#3D6B35] text-white'
                                  : r.status === 'PREPARING'
                                    ? 'bg-[#D97706] text-[#141210]'
                                    : 'bg-[#A63A14] text-white'
                              }`}
                            >
                              <Clock className="h-3 w-3" /> Ronda #{r.roundNumber}
                            </span>
                            <span className="text-xs font-bold text-[#FAF6F0]">
                              {isReady
                                ? '¡Listo para servir en tu mesa!'
                                : r.status === 'PREPARING'
                                  ? 'En preparación (al fuego / barra)'
                                  : 'Recibido en cocina'}
                            </span>
                          </div>

                          <div className="flex items-center gap-2.5">
                            <div className="text-right">
                              <p className="text-[10px] uppercase tracking-wider text-[#B8ABA0]">
                                Tiempo transcurrido
                              </p>
                              <p className="font-mono text-lg font-extrabold leading-none text-[#FCD34D]">
                                {formatElapsedMs(elapsedMs)}
                              </p>
                            </div>
                            {activeTab !== 'ACCOUNT' && (
                              <button
                                type="button"
                                onClick={() => setActiveTab('ACCOUNT')}
                                className="min-h-[36px] touch-manipulation rounded-full bg-white px-3 py-1.5 text-[11px] font-bold text-[#1C1612]"
                              >
                                Ver pedido
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#D6CBC0]">
                          <span>
                            Tiempo estimado: <strong>{r.estimatedRangeLabel}</strong>
                          </span>
                          <span className="font-semibold text-[#FCD34D]">
                            {isReady
                              ? 'En pase · El mesero va en camino'
                              : remainingMin > 0
                                ? `Faltan aprox. ${remainingMin} min`
                                : 'Por salir de cocina'}
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                          <div
                            className={`h-full rounded-full transition-all duration-700 ${
                              isReady ? 'bg-emerald-400' : 'bg-[#D97706]'
                            }`}
                            style={{ width: `${isReady ? 100 : progressPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

        {activeTab === 'MENU' && (
          <div className="space-y-5">
            {promotions.length > 0 && (
              <div className="flex items-center gap-2.5 rounded-2xl border border-amber-300/60 bg-gradient-to-r from-[#FEF3C7] to-[#FDE68A] px-4 py-3 text-xs font-bold text-[#78350F]">
                <Sparkles className="h-4 w-4 shrink-0 text-[#B45309]" />
                <span>
                  Happy Hour activo: {promotions.map((p) => p.name).join(' · ')} (aplicado
                  automáticamente en cuenta)
                </span>
              </div>
            )}

            {/* Buscador y filtro alérgenos */}
            <div className="flex flex-wrap gap-2.5">
              <div className="relative min-w-[210px] flex-1">
                <Search className="absolute left-3.5 top-3 h-4 w-4 text-[#8C7D6F]" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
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

            {/* Categorías */}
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
              {categories.map((cat) => (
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

            {/* Platos con fotos únicas */}
            <div className="grid gap-4 sm:grid-cols-2">
              {filteredItems.map((item) => (
                <article
                  key={item.id}
                  className={`flex gap-3.5 rounded-3xl border bg-white p-3.5 shadow-sm transition ${
                    item.isAvailable
                      ? 'border-[#E8DFD3] hover:border-[#D4C5B3]'
                      : 'border-rose-200 opacity-65'
                  }`}
                >
                  <div className="relative h-28 w-28 shrink-0 overflow-hidden rounded-2xl bg-[#EFE8DE]">
                    <img
                      src={resolveDishImage(item)}
                      alt={item.name}
                      className="h-full w-full object-cover"
                    />
                    {!item.isAvailable && (
                      <div className="absolute inset-0 flex items-center justify-center bg-[#1C1612]/65 text-[11px] font-extrabold uppercase tracking-wider text-white">
                        Agotado
                      </div>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between">
                    <div>
                      <h3 className="font-display text-lg font-bold leading-snug text-[#1C1612]">
                        {item.name}
                      </h3>
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-[#6B5E53]">
                        {item.description}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className="inline-flex items-center gap-1 rounded-full border border-[#EFE8DE] bg-[#FAF6F0] px-2 py-0.5 font-semibold text-[#574B40]">
                          <Clock className="h-2.5 w-2.5 text-[#A63A14]" /> {item.estimatedRangeLabel}
                        </span>
                        {item.isAvailable &&
                          item.stockQuantity !== null &&
                          item.stockQuantity > 0 &&
                          item.stockQuantity <= 5 && (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 font-bold text-amber-900">
                              ¡Últimas {item.stockQuantity}!
                            </span>
                          )}
                        {item.allergens.map((a) => (
                          <span
                            key={a}
                            className="rounded-full bg-rose-50 px-2 py-0.5 font-medium text-rose-700"
                          >
                            {a}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-center justify-between pt-1">
                      <div>
                        <span className="font-mono text-sm font-bold text-[#A63A14]">
                          {formatCop(item.priceCop)}
                        </span>
                        <span className="ml-1.5 text-[10px] text-[#8C7D6F]">
                          {item.taxIncluded ? 'Imp. incl.' : '+ Imp.'}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={!item.isAvailable || busyAction}
                        onClick={() => {
                          if (item.modifiers.length > 0) {
                            const defaults: Record<
                              string,
                              { optionName: string; extraPriceCop: number }
                            > = {};
                            for (const mod of item.modifiers) {
                              if (mod.required && mod.options[0]) {
                                defaults[mod.name] = {
                                  optionName: mod.options[0].name,
                                  extraPriceCop: mod.options[0].extraPriceCop,
                                };
                              }
                            }
                            setSelectedMods(defaults);
                            setModalQty(1);
                            setModalQtyDraft('1');
                            setItemNotes('');
                            setCustomizingItem(item);
                          } else {
                            void mutateCart({
                              action: 'ADD',
                              menuItemId: item.id,
                              quantity: 1,
                              modifiers: [],
                            });
                          }
                        }}
                        className="min-h-[38px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-1.5 text-xs font-bold text-[#FAF6F0] transition hover:bg-[#A63A14] active:scale-95 disabled:opacity-40"
                      >
                        + Pedir
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'ACCOUNT' && (
          <div className="space-y-5">
            {/* Botones rápidos de atención en mesa */}
            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                disabled={assistBusy !== null}
                onClick={() => void handleAssistance('CALL_WAITER')}
                className="flex min-h-[60px] touch-manipulation flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#E8DFD3] bg-white p-3 text-xs font-bold text-[#1C1612] shadow-sm active:scale-95 disabled:opacity-50"
              >
                <BellRing className="h-4 w-4 text-[#A63A14]" />
                {assistBusy === 'CALL_WAITER' ? 'Enviando...' : 'Llamar Mesero'}
              </button>
              <button
                type="button"
                disabled={assistBusy !== null}
                onClick={() => void handleAssistance('CUTLERY_NAPKINS')}
                className="flex min-h-[60px] touch-manipulation flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#E8DFD3] bg-white p-3 text-xs font-bold text-[#1C1612] shadow-sm active:scale-95 disabled:opacity-50"
              >
                <Utensils className="h-4 w-4 text-[#A63A14]" />
                {assistBusy === 'CUTLERY_NAPKINS' ? 'Enviando...' : 'Cubiertos / Serv.'}
              </button>
              <button
                type="button"
                disabled={assistBusy !== null}
                onClick={() => void handleAssistance('CLEAN_TABLE')}
                className="flex min-h-[60px] touch-manipulation flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#E8DFD3] bg-white p-3 text-xs font-bold text-[#1C1612] shadow-sm active:scale-95 disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4 text-[#A63A14]" />
                {assistBusy === 'CLEAN_TABLE' ? 'Enviando...' : 'Recoger Platos'}
              </button>
            </div>

            {/* Rondas enviadas */}
            <div className="rounded-3xl border border-[#E8DFD3] bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between border-b border-[#F2EBE1] pb-3">
                <div>
                  <h2 className="font-display text-xl font-bold text-[#1C1612]">
                    Comandas de tu Mesa ({sessionSummary?.rounds.length ?? 0} rondas)
                  </h2>
                  <p className="text-[11px] text-[#6B5E53]">
                    Seguimiento directo desde cocina y barra
                  </p>
                </div>
                {sessionSummary && (
                  <button
                    type="button"
                    onClick={() => setReceiptModalOpen(true)}
                    className="inline-flex min-h-[36px] touch-manipulation items-center gap-1.5 rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3 py-1.5 text-xs font-bold text-[#1C1612]"
                  >
                    <Receipt className="h-3.5 w-3.5 text-[#A63A14]" /> Pre-Cuenta
                  </button>
                )}
              </div>

              {!sessionSummary || sessionSummary.rounds.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#8C7D6F]">
                  Aún no has enviado rondas. Agrega platos desde La Carta.
                </p>
              ) : (
                <div className="mt-4 space-y-4">
                  {sessionSummary.rounds.map((round) => {
                    const roundItems = sessionSummary.items.filter(
                      (it) => it.orderRoundId === round.id,
                    );
                    const effectiveNow = nowMs + serverClockOffsetMs;
                    const { elapsedMs, remainingMin, progressPct } = computeRoundProgress(
                      round,
                      effectiveNow,
                    );
                    const sentTimeStr = new Date(round.createdAt).toLocaleTimeString('es-CO', {
                      hour: '2-digit',
                      minute: '2-digit',
                    });

                    return (
                      <div
                        key={round.id}
                        className="rounded-2xl border border-[#E5DDD2] bg-[#FAF6F0]/70 p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE8DE] pb-2.5">
                          <div>
                            <p className="text-sm font-extrabold text-[#1C1612]">
                              Ronda #{round.roundNumber}{' '}
                              <span className="font-normal text-xs text-[#6B5E53]">
                                · Enviada {sentTimeStr}
                              </span>
                            </p>
                            <p className="mt-0.5 text-[11px] text-[#6B5E53]">
                              Estimado cocina: <strong>{round.estimatedRangeLabel}</strong>
                            </p>
                          </div>

                          <div className="text-right">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 font-mono text-xs font-extrabold ${
                                round.status === 'DELIVERED' || round.status === 'READY'
                                  ? 'bg-emerald-100 text-[#3D6B35]'
                                  : 'bg-[#1C1612] text-[#FCD34D]'
                              }`}
                            >
                              <Clock className="h-3.5 w-3.5" />
                              {formatElapsedMs(elapsedMs)}
                            </span>
                            <p className="mt-1 text-[10px] font-bold text-[#A63A14]">
                              {round.status === 'DELIVERED'
                                ? 'Entregado en mesa'
                                : round.status === 'READY'
                                  ? '¡Listo para servir!'
                                  : remainingMin > 0
                                    ? `Faltan ~${remainingMin} min`
                                    : 'En pase final'}
                            </p>
                          </div>
                        </div>

                        <div className="h-1.5 overflow-hidden rounded-full bg-[#E5DDD2]">
                          <div
                            className={`h-full rounded-full transition-all duration-700 ${
                              round.status === 'DELIVERED' || round.status === 'READY'
                                ? 'bg-[#3D6B35]'
                                : 'bg-[#A63A14]'
                            }`}
                            style={{
                              width: `${
                                round.status === 'DELIVERED' || round.status === 'READY'
                                  ? 100
                                  : progressPct
                              }%`,
                            }}
                          />
                        </div>

                        <div className="space-y-2.5">
                          {roundItems.map((it) => {
                            const st = ORDER_STEP_LABELS[it.status] ?? {
                              step: 1,
                              label: it.status,
                            };
                            const itemEndMs = (it.deliveredAt ?? it.readyAt)
                              ? Date.parse((it.deliveredAt ?? it.readyAt) as string)
                              : effectiveNow;
                            const itemElapsed = Math.max(0, itemEndMs - Date.parse(it.createdAt));
                            return (
                              <div
                                key={it.id}
                                className="rounded-2xl border border-[#EFE8DE] bg-white p-3 text-xs"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <p className="font-bold text-[#1C1612]">
                                      {it.quantity}x {it.itemName}
                                    </p>
                                    <p className="mt-0.5 text-[11px] font-semibold text-[#A63A14]">
                                      {st.label} · Est. {it.estimatedRangeLabel} ·{' '}
                                      <span className="font-mono">{formatElapsedMs(itemElapsed)}</span>
                                    </p>
                                  </div>
                                  <span
                                    className={`font-mono font-bold ${
                                      it.status === 'CANCELLED'
                                        ? 'text-rose-600 line-through'
                                        : 'text-[#1C1612]'
                                    }`}
                                  >
                                    {it.status === 'CANCELLED'
                                      ? 'Anulado'
                                      : it.isComplimentary
                                        ? 'Cortesía'
                                        : formatCop(
                                            (it.unitPriceCop + it.modifiersTotalCop) * it.quantity,
                                          )}
                                  </span>
                                </div>
                                {st.step > 0 && (
                                  <div className="mt-2 grid grid-cols-4 gap-1.5">
                                    {[1, 2, 3, 4].map((s) => (
                                      <div
                                        key={s}
                                        className={`h-1.5 rounded-full ${
                                          s <= st.step ? 'bg-[#3D6B35]' : 'bg-[#E5DDD2]'
                                        }`}
                                      />
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {sessionSummary && (
              <div className="rounded-3xl border border-[#E8DFD3] bg-white p-5 shadow-sm space-y-4">
                <div className="flex gap-2">
                  <input
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value)}
                    placeholder="Cupón promocional (ej. BIENVENIDO10)"
                    className="min-h-[42px] flex-1 rounded-full border border-[#DDD3C5] bg-[#FAF6F0]/50 px-4 py-2 text-xs uppercase"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const activeAuth = await ensureGuestSession();
                      if (!activeAuth) return;
                      try {
                        await apiFetch('/api/sessions/guest/apply-coupon', {
                          method: 'POST',
                          guestToken: activeAuth.guestToken,
                          body: JSON.stringify({ code: couponCode }),
                        });
                        await loadSessionAndCart(activeAuth.guestToken);
                        showToast('Cupón aplicado.');
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : 'Cupón inválido');
                      }
                    }}
                    className="min-h-[42px] touch-manipulation rounded-full bg-[#1C1612] px-5 py-2 text-xs font-bold text-white"
                  >
                    Aplicar
                  </button>
                </div>

                <div className="space-y-1.5 border-t border-[#EFE8DE] pt-3 text-xs">
                  <div className="flex justify-between text-[#6B5E53]">
                    <span>Base Gravable:</span>
                    <span className="font-mono">{formatCop(sessionSummary.subtotalBaseCop)}</span>
                  </div>
                  {sessionSummary.discountCop > 0 && (
                    <div className="flex items-center justify-between font-bold text-[#3D6B35]">
                      <span className="flex items-center gap-2">
                        Descuento ({sessionSummary.discountCode || 'Happy Hour'}):
                        {sessionSummary.discountCode && (
                          <button
                            type="button"
                            onClick={async () => {
                              const activeAuth = await ensureGuestSession();
                              if (!activeAuth) return;
                              try {
                                await apiFetch('/api/sessions/guest/coupon', {
                                  method: 'DELETE',
                                  guestToken: activeAuth.guestToken,
                                });
                                setCouponCode('');
                                await loadSessionAndCart(activeAuth.guestToken);
                                showToast('Cupón retirado.');
                              } catch (err) {
                                showToast(
                                  err instanceof Error ? err.message : 'No se pudo quitar el cupón',
                                );
                              }
                            }}
                            className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-[#3D6B35] hover:bg-emerald-100"
                          >
                            Quitar
                          </button>
                        )}
                      </span>
                      <span className="font-mono">-{formatCop(sessionSummary.discountCop)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-[#6B5E53]">
                    <span>Impoconsumo / IVA:</span>
                    <span className="font-mono">
                      {formatCop(sessionSummary.impoconsumoCop + sessionSummary.vatCop)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#6B5E53]">
                    <span>Pagado hasta ahora:</span>
                    <span className="font-mono">{formatCop(sessionSummary.paidCop)}</span>
                  </div>
                  <div className="flex justify-between border-t border-dashed border-[#DDD3C5] pt-2 text-lg font-extrabold text-[#1C1612]">
                    <span className="font-display">Saldo por Pagar</span>
                    <span className="font-mono text-[#A63A14]">
                      {formatCop(sessionSummary.balanceCop)}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Pago al Final (Físico en Mesa o En Línea) */}
            {sessionSummary && sessionSummary.balanceCop > 0 && (
              <div className="rounded-3xl border border-[#E8DFD3] bg-white p-5 shadow-sm space-y-4">
                <h2 className="font-display flex items-center gap-2 text-xl font-bold text-[#1C1612]">
                  <CreditCard className="h-5 w-5 text-[#A63A14]" />
                  ¿Cómo deseas pagar al finalizar?
                </h2>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 text-xs">
                  {(
                    [
                      ['CASH', 'Efectivo en Mesa'],
                      ['POS_CARD', 'Datáfono en Mesa'],
                      ['WOMPI_NEQUI', 'Nequi (Online)'],
                      ['WOMPI_DAVIPLATA', 'Daviplata'],
                      ['WOMPI_PSE', 'PSE Bancos'],
                      ['WOMPI_CARD', 'Tarjeta Online'],
                    ] as const
                  ).map(([method, label]) => (
                    <button
                      type="button"
                      key={method}
                      onClick={() => setPayMethod(method)}
                      className={`min-h-[44px] touch-manipulation rounded-2xl border px-3 py-2.5 font-bold transition ${
                        payMethod === method
                          ? 'border-[#A63A14] bg-[#FAF6F0] text-[#A63A14]'
                          : 'border-[#E5DDD2] bg-white text-[#574B40]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* División de cuenta opcional */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
                  {(
                    [
                      ['FULL', 'Total'],
                      ['EQUAL', 'Dividir en N'],
                      ['BY_ITEMS', 'Mis Ítems'],
                      ['PARTIAL', 'Abono'],
                    ] as const
                  ).map(([m, label]) => (
                    <button
                      type="button"
                      key={m}
                      onClick={() => setSplitMode(m)}
                      className={`min-h-[40px] touch-manipulation rounded-2xl border py-2 font-bold transition ${
                        splitMode === m
                          ? 'border-[#1C1612] bg-[#1C1612] text-white'
                          : 'border-[#E5DDD2] bg-[#FAF6F0] text-[#574B40]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {splitMode === 'EQUAL' && (
                  <div className="flex items-center gap-3 rounded-2xl bg-[#FAF6F0] p-3 text-xs">
                    <Users className="h-4 w-4 text-[#A63A14]" />
                    <span>Personas:</span>
                    <input
                      type="number"
                      min={2}
                      max={15}
                      value={splitParts}
                      onChange={(e) => setSplitParts(Math.max(2, Number(e.target.value)))}
                      className="w-16 rounded-xl border border-[#DDD3C5] bg-white px-2.5 py-1 text-center font-bold"
                    />
                    <span className="font-mono font-bold text-[#A63A14]">
                      Cuota:{' '}
                      {formatCop(
                        splitAmountEquallyCop(sessionSummary.availableToPayCop, splitParts)[0],
                      )}
                    </span>
                  </div>
                )}

                {splitMode === 'PARTIAL' && (
                  <div className="flex items-center gap-3 rounded-2xl bg-[#FAF6F0] p-3 text-xs">
                    <span>Abono (COP):</span>
                    <input
                      type="number"
                      min={Math.min(1000, sessionSummary.availableToPayCop)}
                      max={sessionSummary.availableToPayCop}
                      value={partialAmountCop}
                      onChange={(e) => setPartialAmountCop(Number(e.target.value))}
                      className="w-36 rounded-xl border border-[#DDD3C5] bg-white px-3 py-1.5 font-mono"
                    />
                  </div>
                )}

                {splitMode === 'BY_ITEMS' && (
                  <div className="space-y-1.5">
                    {sessionSummary.items
                      .filter((it) => it.status !== 'CANCELLED')
                      .map((it) => {
                        const isMine =
                          it.participantAlias.trim().toLowerCase() ===
                          (guestAuth?.alias || guestAlias).trim().toLowerCase();
                        return (
                          <label
                            key={it.id}
                            className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${
                              it.isPaid
                                ? 'border-emerald-200 bg-emerald-50/50 opacity-60'
                                : isMine
                                  ? 'border-[#A63A14]/40 bg-[#FAF6F0]'
                                  : 'border-[#EFE8DE] bg-[#FAF6F0]/60'
                            }`}
                          >
                            <span className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                disabled={Boolean(it.isPaid)}
                                checked={selectedItemIds.includes(it.id)}
                                onChange={(e) => {
                                  setSelectedItemIds((prev) =>
                                    e.target.checked
                                      ? [...prev, it.id]
                                      : prev.filter((x) => x !== it.id),
                                  );
                                }}
                              />
                              <span>
                                {it.quantity}x {it.itemName}{' '}
                                <span className="text-[10px] text-[#6B5E53]">
                                  ({it.participantAlias}
                                  {isMine ? ' · Tú' : ''})
                                </span>
                                {it.isPaid && (
                                  <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-[#3D6B35]">
                                    Pagado
                                  </span>
                                )}
                              </span>
                            </span>
                            <span className="font-mono font-bold">
                              {formatCop((it.unitPriceCop + it.modifiersTotalCop) * it.quantity)}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                )}

                {/* Propina Voluntaria */}
                <div className="rounded-2xl border border-[#EFE3CE] bg-[#FDF8EC] p-4 space-y-2">
                  <p className="text-xs font-bold text-[#78350F]">Propina Voluntaria</p>
                  <div className="flex flex-wrap gap-2 text-xs">
                    {(['0', '10', 'CUSTOM'] as const).map((m) => (
                      <button
                        type="button"
                        key={m}
                        onClick={() => setTipMode(m)}
                        className={`min-h-[36px] touch-manipulation rounded-full px-3.5 py-1.5 font-bold transition ${
                          tipMode === m
                            ? 'bg-[#B45309] text-white'
                            : 'border border-[#E8D7B4] bg-white text-[#78350F]'
                        }`}
                      >
                        {m === '0' ? 'Sin propina' : m === '10' ? '10% Sugerido' : 'Otro valor'}
                      </button>
                    ))}
                  </div>
                  {tipMode === 'CUSTOM' && (
                    <input
                      type="number"
                      min={0}
                      value={customTipCop}
                      onChange={(e) => setCustomTipCop(Number(e.target.value))}
                      placeholder="Valor en COP"
                      className="w-40 rounded-xl border border-[#E8D7B4] bg-white px-3 py-1.5 font-mono text-xs"
                    />
                  )}
                  <p className="text-[10px] leading-relaxed text-[#92400E]">{TIP_LEGAL_NOTICE_CO}</p>
                </div>

                <div className="rounded-2xl border border-[#E5DDD2] bg-[#FAF6F0] p-3.5 text-xs space-y-1">
                  <div className="flex justify-between text-[#6B5E53]">
                    <span>Consumo a pagar:</span>
                    <span className="font-mono font-bold text-[#1C1612]">
                      {formatCop(checkoutPreview.consumptionCop)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#6B5E53]">
                    <span>Propina voluntaria:</span>
                    <span className="font-mono font-bold text-[#1C1612]">
                      {formatCop(checkoutPreview.tipCop)}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-dashed border-[#DDD3C5] pt-1.5 text-sm font-extrabold text-[#1C1612]">
                    <span>Total a pagar ahora:</span>
                    <span className="font-mono text-[#A63A14]">
                      {formatCop(checkoutPreview.totalCop)}
                    </span>
                  </div>
                </div>

                {payMethod.startsWith('WOMPI_') && sessionSummary.wompiConfigured === false && (
                  <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs space-y-2 text-amber-950">
                    <p className="font-extrabold">
                      Pagos en línea con Wompi aún no configurados en el comercio
                    </p>
                    <p className="leading-relaxed">
                      Para cobrar online (Nequi / Daviplata / PSE / Tarjeta) configura tus llaves en{' '}
                      <Link href="/staff" className="underline font-bold">
                        /staff → Pasarela Wompi
                      </Link>
                      . Mientras tanto, puedes pagar tu cuenta de{' '}
                      <strong className="font-mono">{formatCop(checkoutPreview.totalCop)}</strong> en{' '}
                      <strong>Efectivo</strong> o <strong>Datáfono en Mesa</strong>.
                    </p>
                    <button
                      type="button"
                      onClick={() => setPayMethod('CASH')}
                      className="min-h-[36px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-1.5 font-bold text-white"
                    >
                      Cambiar a Efectivo en Mesa
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  disabled={
                    busyAction ||
                    checkoutPreview.consumptionCop <= 0 ||
                    (payMethod.startsWith('WOMPI_') && sessionSummary.wompiConfigured === false)
                  }
                  onClick={handleInitiatePayment}
                  className="min-h-[48px] w-full touch-manipulation rounded-full bg-[#3D6B35] py-3.5 text-sm font-bold text-white shadow hover:bg-[#31572A] disabled:opacity-50"
                >
                  {payMethod.startsWith('WOMPI_')
                    ? `Pagar en Línea con Wompi · ${formatCop(checkoutPreview.totalCop)}`
                    : payMethod === 'CASH'
                      ? `Pedir Cuenta (Efectivo) · ${formatCop(checkoutPreview.totalCop)}`
                      : `Pedir Datáfono en Mesa · ${formatCop(checkoutPreview.totalCop)}`}
                </button>

                {pendingDigitalTx?.checkout && pendingDigitalTx.checkout.configured && (
                  <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-xs space-y-2.5">
                    <p className="font-bold text-sky-950">
                      Pasarela Wompi Colombia (
                      {pendingDigitalTx.checkout.env === 'production'
                        ? 'Producción Real COP'
                        : 'Sandbox Oficial Wompi'}
                      ) · Ref. <span className="font-mono">{pendingDigitalTx.checkout.reference}</span>
                    </p>
                    <p className="text-[11px] text-sky-900">
                      Valor a cobrar:{' '}
                      <strong className="font-mono">
                        {formatCop(pendingDigitalTx.amountCop + pendingDigitalTx.tipCop)}
                      </strong>
                      . Si ya completaste el pago en Nequi, PSE o Tarjeta, presiona Verificar.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={wompiVerifying}
                        onClick={() =>
                          void openWompiWidget(pendingDigitalTx.id, pendingDigitalTx.checkout!)
                        }
                        className="min-h-[40px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-2 font-bold text-white"
                      >
                        Abrir Pasarela Wompi
                      </button>
                      <a
                        href={pendingDigitalTx.checkout.checkoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[40px] touch-manipulation items-center rounded-full border border-sky-300 bg-white px-4 py-2 font-bold text-sky-950"
                      >
                        Abrir en Nueva Pestaña
                      </a>
                      <button
                        type="button"
                        disabled={wompiVerifying}
                        onClick={() =>
                          void verifyWompiPayment({
                            transactionId: pendingDigitalTx.id,
                            reference: pendingDigitalTx.checkout?.reference,
                          })
                        }
                        className="min-h-[40px] touch-manipulation rounded-full bg-[#3D6B35] px-4 py-2 font-bold text-white disabled:opacity-50"
                      >
                        {wompiVerifying ? 'Verificando...' : 'Verificar Estado en Wompi'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction || wompiVerifying}
                        onClick={() => void handleCancelPendingPayment(pendingDigitalTx.id)}
                        className="min-h-[40px] touch-manipulation rounded-full border border-rose-300 bg-white px-4 py-2 font-bold text-rose-700"
                      >
                        Cancelar y cambiar método
                      </button>
                    </div>
                  </div>
                )}

                {pendingDigitalTx?.checkout && !pendingDigitalTx.checkout.configured && (
                  <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs space-y-2 text-amber-950">
                    <p className="font-extrabold">
                      Falta configurar las llaves reales de Wompi en el comercio
                    </p>
                    <p className="leading-relaxed">
                      Para probar pagos reales con Nequi, PSE o Tarjeta en{' '}
                      <strong>Wompi Colombia</strong>, ingresa en{' '}
                      <Link href="/staff" className="underline font-bold">
                        /staff → Pasarela Wompi
                      </Link>{' '}
                      con <code>fran@recepcion.com</code> (clave <code>1234</code>) y guarda tus
                      llaves de <strong>comercios.wompi.co</strong>. Mientras tanto, puedes cobrar en{' '}
                      <strong>Efectivo</strong> o <strong>Datáfono en Mesa</strong>.
                    </p>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleCancelPendingPayment(pendingDigitalTx.id)}
                      className="min-h-[38px] touch-manipulation rounded-full bg-[#1C1612] px-4 py-1.5 font-bold text-white"
                    >
                      Cambiar a Efectivo o Datáfono
                    </button>
                  </div>
                )}

                {!pendingDigitalTx &&
                  sessionSummary.payments.find(
                    (p) => p.status === 'VERIFYING' || p.status === 'INITIATED',
                  ) && (() => {
                    const pendingP = sessionSummary.payments.find(
                      (p) => p.status === 'VERIFYING' || p.status === 'INITIATED',
                    )!;
                    const isDigitalPending = pendingP.status === 'VERIFYING';
                    return (
                      <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-xs space-y-2">
                        <p className="font-bold text-sky-950">
                          {isDigitalPending
                            ? 'Pago digital pendiente de validación'
                            : `Solicitud de pago físico (${pendingP.method}) enviada al mesero`}{' '}
                          ({formatCop(pendingP.amountCop + pendingP.tipCop)})
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {isDigitalPending && (
                            <button
                              type="button"
                              disabled={wompiVerifying}
                              onClick={() =>
                                void verifyWompiPayment({
                                  transactionId: pendingP.id,
                                  reference: pendingP.providerReference ?? undefined,
                                })
                              }
                              className="min-h-[40px] touch-manipulation rounded-full bg-[#3D6B35] px-4 py-2 font-bold text-white disabled:opacity-50"
                            >
                              {wompiVerifying ? 'Consultando Wompi...' : 'Verificar Pago en Wompi'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyAction || wompiVerifying}
                            onClick={() => void handleCancelPendingPayment(pendingP.id)}
                            className="min-h-[40px] touch-manipulation rounded-full border border-rose-300 bg-white px-4 py-2 font-bold text-rose-700"
                          >
                            Cancelar y cambiar método
                          </button>
                        </div>
                      </div>
                    );
                  })()}
              </div>
            )}

            {/* Factura Electrónica por Correo (solo si el cliente la solicita) */}
            <div className="rounded-3xl border border-[#E8DFD3] bg-white p-5 shadow-sm space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-xl font-bold text-[#1C1612]">
                    ¿Necesitas Factura Electrónica por Correo?
                  </h2>
                  <p className="text-[11px] text-[#6B5E53]">
                    Opcional — solo si requieres envío a tu correo o a nombre de tu NIT/Cédula.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setWantElectronicInvoice((v) => !v)}
                  className="min-h-[36px] touch-manipulation rounded-full border border-[#DDD3C5] bg-[#FAF6F0] px-3.5 py-1.5 text-xs font-bold text-[#1C1612]"
                >
                  {wantElectronicInvoice ? 'Ocultar' : 'Ingresar Correo / NIT'}
                </button>
              </div>

              {sessionSummary?.invoices[0] && (
                <div className="flex items-center justify-between rounded-2xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-[#3D6B35]">
                  <span className="flex items-center gap-1.5 font-bold">
                    <CheckCircle2 className="h-4 w-4" />
                    DIAN {sessionSummary.invoices[0].dianStatus} ·{' '}
                    {sessionSummary.invoices[0].invoiceNumber || 'En cola'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setReceiptModalOpen(true)}
                    className="font-bold underline"
                  >
                    Ver Comprobante
                  </button>
                </div>
              )}

              {sessionSummary?.desiredDocType === 'FEV' && !sessionSummary?.invoices[0] && (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-[#3D6B35]">
                  Factura Electrónica (FEV) configurada para {sessionSummary.desiredCustomerName} (
                  {sessionSummary.desiredCustomerDocNumber}). Se emitirá al cerrar la cuenta.
                </div>
              )}

              {wantElectronicInvoice && !sessionSummary?.invoices[0] && (
                <InvoicePreferenceForm
                  docType={docType}
                  setDocType={setDocType}
                  customerDocType={customerDocType}
                  setCustomerDocType={setCustomerDocType}
                  customerDocNumber={customerDocNumber}
                  setCustomerDocNumber={setCustomerDocNumber}
                  customerName={customerName}
                  setCustomerName={setCustomerName}
                  customerEmail={customerEmail}
                  setCustomerEmail={setCustomerEmail}
                  fiscalSavedMsg={fiscalSavedMsg}
                  busyAction={busyAction}
                  submitLabel="Guardar Datos de Factura"
                  onSubmit={handleIssueInvoice}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Barra Flotante Inferior de Carrito */}
      {totalCartCount > 0 && !cartDrawerOpen && (
        <div className="fixed bottom-4 left-1/2 z-40 w-[calc(100%-2rem)] max-w-md -translate-x-1/2">
          <button
            type="button"
            onClick={() => setCartDrawerOpen(true)}
            className="flex min-h-[52px] w-full touch-manipulation items-center justify-between rounded-full border border-white/10 bg-[#1C1612] px-5 py-3.5 text-sm font-bold text-[#FAF6F0] shadow-2xl active:scale-98"
          >
            <span className="inline-flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#A63A14] text-xs font-extrabold text-white">
                {totalCartCount}
              </span>
              Ver Pedido de la Mesa
            </span>
            <span className="font-mono text-[#FCD34D]">{formatCop(cart.subtotalCop)}</span>
          </button>
        </div>
      )}
        </>
      )}

      {/* Modal Personalización del Plato */}
      {customizingItem && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#1C1612]/65 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-md overflow-hidden rounded-t-3xl bg-[#FAF6F0] shadow-2xl sm:rounded-3xl">
            <div className="relative h-40 bg-[#1C1612]">
              <img
                src={resolveDishImage(customizingItem)}
                alt={customizingItem.name}
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#1C1612]/90 to-transparent" />
              <div className="absolute bottom-3 left-5 right-5 text-white">
                <h3 className="font-display text-2xl font-bold">{customizingItem.name}</h3>
                <p className="font-mono text-xs text-[#FCD34D]">
                  {formatCop(customizingItem.priceCop)}
                </p>
              </div>
            </div>

            <div className="space-y-4 p-5">
              {customizingItem.modifiers.map((mod) => (
                <div key={mod.name}>
                  <p className="text-xs font-bold text-[#1C1612]">
                    {mod.name} {mod.required && <span className="text-[#A63A14]">*</span>}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {mod.options.map((opt) => {
                      const active = selectedMods[mod.name]?.optionName === opt.name;
                      return (
                        <button
                          type="button"
                          key={opt.name}
                          onClick={() =>
                            setSelectedMods((prev) => ({
                              ...prev,
                              [mod.name]: {
                                optionName: opt.name,
                                extraPriceCop: opt.extraPriceCop,
                              },
                            }))
                          }
                          className={`min-h-[38px] touch-manipulation rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                            active
                              ? 'border-[#A63A14] bg-[#A63A14] text-white'
                              : 'border-[#DDD3C5] bg-white text-[#574B40]'
                          }`}
                        >
                          {opt.name}
                          {opt.extraPriceCop > 0 ? ` (+${formatCop(opt.extraPriceCop)})` : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <div>
                <label className="text-xs font-bold text-[#1C1612]">Notas para cocina</label>
                <input
                  value={itemNotes}
                  onChange={(e) => setItemNotes(e.target.value)}
                  placeholder="Ej. Sin cebolla, salsa aparte..."
                  className="mt-1.5 w-full rounded-xl border border-[#DDD3C5] bg-white px-3.5 py-2 text-xs"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <div>
                  <span className="text-xs font-bold text-[#1C1612]">Cantidad</span>
                  {modalQty > 5 && (
                    <p className="text-[10px] font-semibold text-[#A63A14]">
                      Digita la cantidad deseada
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next = Math.max(1, modalQty - 1);
                      setModalQty(next);
                      setModalQtyDraft(String(next));
                    }}
                    className="flex h-9 w-9 touch-manipulation items-center justify-center rounded-full border border-[#DDD3C5] bg-white"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  {modalQty > 5 ? (
                    <input
                      type="number"
                      min={1}
                      max={customizingItem.stockQuantity ?? 500}
                      value={modalQtyDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setModalQtyDraft(raw);
                        const parsed = parseInt(raw, 10);
                        if (!Number.isNaN(parsed) && parsed >= 1) {
                          const maxAllowed = customizingItem.stockQuantity ?? 500;
                          setModalQty(Math.min(maxAllowed, parsed));
                        }
                      }}
                      onBlur={() => {
                        const maxAllowed = customizingItem.stockQuantity ?? 500;
                        const parsed = parseInt(modalQtyDraft, 10);
                        const next =
                          Number.isNaN(parsed) || parsed < 1 ? 1 : Math.min(maxAllowed, parsed);
                        setModalQty(next);
                        setModalQtyDraft(String(next));
                      }}
                      className="h-9 w-20 rounded-xl border border-[#A63A14] bg-white px-2 text-center font-mono text-sm font-bold text-[#1C1612]"
                    />
                  ) : (
                    <span className="min-w-[24px] text-center font-mono text-sm font-bold">
                      {modalQty}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={
                      modalQty >= (customizingItem.stockQuantity ?? 500)
                    }
                    onClick={() => {
                      const maxAllowed = customizingItem.stockQuantity ?? 500;
                      const next = Math.min(maxAllowed, modalQty + 1);
                      setModalQty(next);
                      setModalQtyDraft(String(next));
                    }}
                    className="flex h-9 w-9 touch-manipulation items-center justify-center rounded-full border border-[#DDD3C5] bg-white disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setCustomizingItem(null)}
                  className="min-h-[44px] flex-1 touch-manipulation rounded-full border border-[#DDD3C5] bg-white py-2.5 text-xs font-bold text-[#574B40]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const modsArray = Object.entries(selectedMods).map(([groupName, opt]) => ({
                      groupName,
                      optionName: opt.optionName,
                      extraPriceCop: opt.extraPriceCop,
                    }));
                    void mutateCart({
                      action: 'ADD',
                      menuItemId: customizingItem.id,
                      quantity: modalQty,
                      modifiers: modsArray,
                      notes: itemNotes || undefined,
                    });
                    setCustomizingItem(null);
                  }}
                  className="min-h-[44px] flex-1 touch-manipulation rounded-full bg-[#A63A14] py-2.5 text-xs font-bold text-white"
                >
                  Agregar ·{' '}
                  {formatCop(
                    (customizingItem.priceCop +
                      Object.values(selectedMods).reduce((acc, m) => acc + m.extraPriceCop, 0)) *
                      modalQty,
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Drawer Carrito */}
      {cartDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#1C1612]/60 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-md flex-col bg-[#FAF6F0] p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#E5DDD2] pb-3.5">
              <div>
                <h2 className="font-display text-2xl font-bold text-[#1C1612]">
                  Pedido · Mesa {resolved?.table.number}
                </h2>
                <p className="text-[11px] text-[#6B5E53]">
                  Directo a Cocina y Barra (sin registro)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCartDrawerOpen(false)}
                className="min-h-[38px] touch-manipulation rounded-full border border-[#DDD3C5] bg-white px-4 py-1.5 text-xs font-bold"
              >
                Cerrar
              </button>
            </div>

            <div className="mt-3">
              <input
                value={guestAlias}
                onChange={(e) => setGuestAlias(e.target.value)}
                placeholder="Tu nombre (opcional, para identificar tu plato)"
                className="w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-xs"
              />
            </div>

            <div className="mt-3 flex-1 space-y-2.5 overflow-y-auto">
              {cart.items.length === 0 ? (
                <p className="py-12 text-center text-sm text-[#8C7D6F]">
                  Aún no han agregado platos a esta ronda.
                </p>
              ) : (
                cart.items.map((it) => {
                  const catalogItem = items.find((m) => m.id === it.menuItemId);
                  const totalQtyForDish = cart.items
                    .filter((c) => c.menuItemId === it.menuItemId)
                    .reduce((acc, c) => acc + c.quantity, 0);
                  const reachedStock =
                    catalogItem?.stockQuantity !== null &&
                    catalogItem?.stockQuantity !== undefined &&
                    totalQtyForDish >= catalogItem.stockQuantity;
                  return (
                  <div
                    key={it.cartItemId}
                    className="rounded-2xl border border-[#E8DFD3] bg-white p-3.5 text-xs shadow-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-bold text-[#1C1612]">{it.itemName}</p>
                        <p className="text-[10px] font-semibold text-[#A63A14]">
                          Por: {it.participantAlias}
                        </p>
                        {it.modifiers.length > 0 && (
                          <p className="text-[11px] text-[#6B5E53]">
                            {it.modifiers.map((m) => m.optionName).join(', ')}
                          </p>
                        )}
                        {it.notes && <p className="text-[11px] italic text-[#8C7D6F]">{it.notes}</p>}
                      </div>
                      <span className="font-mono font-bold text-[#1C1612]">
                        {formatCop((it.unitPriceCop + it.modifiersTotalCop) * it.quantity)}
                      </span>
                    </div>
                    <div className="mt-2.5 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => {
                          const nextQty = it.quantity - 1;
                          setCartQtyDrafts((prev) => {
                            const copy = { ...prev };
                            delete copy[it.cartItemId];
                            return copy;
                          });
                          void mutateCart({
                            action: 'UPDATE_QTY',
                            cartItemId: it.cartItemId,
                            quantity: nextQty,
                          });
                        }}
                        className="min-h-[36px] min-w-[36px] touch-manipulation rounded-full border border-[#E5DDD2] bg-[#FAF6F0] flex items-center justify-center disabled:opacity-40"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      {it.quantity > 5 ? (
                        (() => {
                          const otherQtyForDish = totalQtyForDish - it.quantity;
                          const maxAllowed =
                            catalogItem?.stockQuantity !== null &&
                            catalogItem?.stockQuantity !== undefined
                              ? Math.max(1, catalogItem.stockQuantity - otherQtyForDish)
                              : 500;
                          const draftVal = cartQtyDrafts[it.cartItemId] ?? String(it.quantity);
                          const parsedDraft = parseInt(draftVal, 10);
                          const draftDirty =
                            !Number.isNaN(parsedDraft) &&
                            parsedDraft >= 1 &&
                            Math.min(maxAllowed, parsedDraft) !== it.quantity;

                          const commitDraft = () => {
                            const parsed = parseInt(draftVal, 10);
                            if (Number.isNaN(parsed) || parsed < 1) {
                              setCartQtyDrafts((prev) => {
                                const copy = { ...prev };
                                delete copy[it.cartItemId];
                                return copy;
                              });
                              return;
                            }
                            const clamped = Math.min(maxAllowed, parsed);
                            if (parsed > maxAllowed) {
                              showToast(`Máximo permitido: ${maxAllowed} unidades.`);
                            }
                            setCartQtyDrafts((prev) => {
                              const copy = { ...prev };
                              delete copy[it.cartItemId];
                              return copy;
                            });
                            if (clamped !== it.quantity) {
                              void mutateCart({
                                action: 'UPDATE_QTY',
                                cartItemId: it.cartItemId,
                                quantity: clamped,
                              });
                            }
                          };

                          return (
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={1}
                                max={maxAllowed}
                                aria-label={`Cantidad para ${it.itemName}`}
                                value={draftVal}
                                onChange={(e) =>
                                  setCartQtyDrafts((prev) => ({
                                    ...prev,
                                    [it.cartItemId]: e.target.value,
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    commitDraft();
                                  }
                                }}
                                onBlur={commitDraft}
                                className="h-9 w-16 rounded-xl border border-[#A63A14] bg-white px-2 text-center font-mono text-sm font-bold text-[#1C1612]"
                              />
                              {draftDirty && (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={commitDraft}
                                  className="h-9 rounded-xl bg-[#3D6B35] px-2.5 text-[11px] font-bold text-white"
                                >
                                  OK
                                </button>
                              )}
                            </div>
                          );
                        })()
                      ) : (
                        <span className="min-w-[22px] text-center font-mono text-sm font-bold">
                          {it.quantity}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={busyAction || reachedStock || it.quantity >= 500}
                        onClick={() => {
                          setCartQtyDrafts((prev) => {
                            const copy = { ...prev };
                            delete copy[it.cartItemId];
                            return copy;
                          });
                          void mutateCart({
                            action: 'UPDATE_QTY',
                            cartItemId: it.cartItemId,
                            quantity: it.quantity + 1,
                          });
                        }}
                        className="min-h-[36px] min-w-[36px] touch-manipulation rounded-full border border-[#E5DDD2] bg-[#FAF6F0] flex items-center justify-center disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          mutateCart({
                            action: 'REMOVE',
                            cartItemId: it.cartItemId,
                          })
                        }
                        className="ml-2 min-h-[36px] min-w-[36px] touch-manipulation text-rose-600 flex items-center justify-center"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>

            <div className="border-t border-[#E5DDD2] pt-4 space-y-3">
              <div className="flex items-center justify-between text-base font-extrabold">
                <span className="font-display">Subtotal Ronda</span>
                <div className="flex items-center gap-3">
                  {cart.items.length > 0 && (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void mutateCart({ action: 'CLEAR' })}
                      className="text-[11px] font-bold text-rose-700 underline hover:text-rose-900"
                    >
                      Vaciar
                    </button>
                  )}
                  <span className="font-mono text-[#A63A14]">{formatCop(cart.subtotalCop)}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={cart.items.length === 0 || busyAction}
                onClick={handleConfirmRound}
                className="min-h-[48px] w-full touch-manipulation rounded-full bg-[#A63A14] py-3.5 text-sm font-bold text-white shadow hover:bg-[#8E300F] disabled:opacity-40"
              >
                Enviar Ronda a Cocina y Barra
              </button>
            </div>
          </div>
        </div>
      )}

      {receiptModalOpen && (guestAuth || closedSessionId) && (
        <ThermalReceiptModal
          sessionId={guestAuth?.sessionId || closedSessionId!}
          guestToken={guestAuth?.guestToken ?? null}
          receiptToken={
            closedReceiptToken || sessionSummary?.receiptToken || guestAuth?.receiptToken || null
          }
          onClose={() => setReceiptModalOpen(false)}
        />
      )}
    </main>
  );
}
