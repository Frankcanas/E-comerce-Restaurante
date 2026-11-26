# 03 • Arquitectura Técnica, Modelo de Datos y Contratos (v2)

> **Enfoque:** Arquitectura modular orientada a eventos y tiempo real (`NestJS + Socket.IO + Next.js + Three.js`), Multi-Tenant desde el Día 1, tolerante a fallos en local y optimizada para redes móviles 4G.

---

## 1. Estructura Recomendada del Monorepo

```text
/
├── apps/
│   ├── web/                  # Next.js (App Router) + Tailwind + Shadcn/UI + Three.js (R3F)
│   │   ├── (client)/         # App Comensal QR (Menú Primero + Mapa 3D Lazy + Checkout)
│   │   ├── (kds)/            # Pantallas Cocina Caliente, Fría, Barra y Postres
│   │   ├── (waiter)/         # Vista móvil simplificada del Mesero
│   │   ├── (reception)/      # Panel de Recepción, Caja y Validación
│   │   └── (admin)/          # Editor de Salón, Catálogo, Descuentos y Analítica
│   └── api/                  # NestJS (TypeScript) + Prisma + Socket.IO + BullMQ
│       └── src/modules/      # auth, tenants, tables, menu, cart, orders, kds, payments, billing, analytics, audit
└── packages/
    └── shared/               # Tipos TS, máquinas de estado, esquemas Zod, calculadora COP/Impuestos/Propina
```

**Ventaja clave:** Al centralizar en `packages/shared` las utilidades de cálculo monetario COP, impuestos (`Impoconsumo`/`IVA`) y validadores `Zod`, tanto el preview en frontend como la validación autoritativa en backend usan exactamente las mismas reglas matemáticas.

---

## 2. Corrección de Arquitectura 3D (Tipo Odoo Ligero y Editable)

Para cumplir simultáneamente con la edición en vivo (`US-01`) y peso `< 500 KB` (`US-02`), el visor 3D se divide en dos capas desacopladas:

1. **Capa Estática del Local (Opcional / Cacheable en CDN):**
   - Piso, delimitación de zonas (`Salón`, `Terraza`), muros o barras fijas generados de forma paramétrica o con un único entorno `.glb` comprimido con **Draco** (`< 200 KB`).
2. **Capa Dinámica de Mesas (JSON en Redis + `InstancedMesh`):**
   - La base de datos guarda solo coordenadas y metadatos de cada mesa: `table_number, shape (SQUARE|ROUND|RECT), pos_x, pos_y, pos_z, rotation_y, width, depth, capacity, zone`.
   - El frontend carga pocos prefabs 3D genéricos (mesa cuadrada, redonda, rectangular y silla) y los renderiza con `THREE.InstancedMesh` en **1 sola llamada de dibujo (*draw call*) por tipo**, cambiando el color de cada instancia al instante según los eventos WebSocket.
   - **Carga bajo demanda:** El módulo WebGL (`Three.js` + `React Three Fiber`) se importa con `next/dynamic({ ssr: false })` únicamente cuando el usuario entra a la pestaña *"Salón 3D"* o al editor del Admin, manteniendo la primera carga del Menú QR libre de JS pesado (`< 1.5s`).

---

## 3. Modelo de Datos Relacional Base (PostgreSQL + Prisma)

Todas las entidades operativas incluyen `restaurant_id` y `branch_id` para garantizar aislamiento Multi-Tenant.

### 3.1 Entidades Principales y Campos Críticos

- **`restaurants` / `branches`:** Configuración tributaria (`tax_regime`, `default_tax_included`), política de seguridad de mesa (`require_session_pin: boolean`), proveedor DIAN configurado (`SIIGO | ALEGRA | DATAICO`) y configuración de redondeo en efectivo (`50 | 100`).
- **`users`:** `id, restaurant_id, branch_id, role (ADMIN|RECEPTION|KDS|WAITER), email, password_hash, quick_pin_hash, active`.
- **`tables`:** `id, restaurant_id, branch_id, code_token (opaco único para QR), number, zone, shape, capacity, pos_x, pos_y, rotation_y, status (AVAILABLE|RESERVED|OCCUPIED|PAYMENT_PENDING|CLEANING|MERGED), merged_into_table_id`.
- **`reservations`:** `id, restaurant_id, branch_id, table_id, customer_name, customer_phone, party_size, reserved_for, status (CONFIRMED|CHECKED_IN|CANCELLED|NO_SHOW), expires_at`.
- **`table_sessions` (Cuenta Abierta):**
  - `id, restaurant_id, branch_id, table_id, visit_pin_hash, status (OPEN|PAYMENT_PENDING|CLOSED|CANCELLED), opened_by_user_id, opened_at, closed_at`
  - `subtotal_cop, discount_cop, tax_cop, tip_cop, total_cop, paid_cop, balance_cop` (valores enteros en pesos COP o `DECIMAL(12,2)` consistente con `packages/shared`).
  - `cart_version` (entero incremental para concurrencia optimista del carrito colaborativo en Redis/BD).
- **`menu_categories` / `menu_items` / `modifier_groups`:**
  - `menu_items`: `id, restaurant_id, branch_id, category_id, name, price_cop, tax_type (IMPOCONSUMO_8|IVA_19|IVA_5|EXEMPT_0), tax_included (bool), station (COCINA_CALIENTE|COCINA_FRIA|BARRA|POSTRES), prep_time_base_min, is_available (bool), stock_quantity (int nullable)`.
- **`order_rounds` (Rondas/Comandas):** `id, table_session_id, round_number, idempotency_key (UNIQUE), created_at`.
- **`order_items`:**
  - `id, order_round_id, menu_item_id, participant_alias, station, quantity`
  - **Snapshot inmutable al momento de pedir:** `unit_price_cop, tax_type, tax_rate_bps, tax_included, modifiers_json, notes`
  - `status (RECEIVED|PREPARING|READY|DELIVERED|CANCELLED), is_complimentary (bool), cancel_reason, cancelled_by_user_id`.
- **`payment_transactions`:**
  - `id, table_session_id, method (WOMPI_NEQUI|WOMPI_PSE|WOMPI_CARD|WOMPI_DAVIPLATA|CASH|POS_CARD), split_mode (FULL|EQUAL|BY_ITEMS|PARTIAL)`
  - `amount_cop, tip_cop, cash_received_cop, change_cop`
  - `status (INITIATED|VERIFYING|APPROVED|REJECTED|EXPIRED|REFUNDED)`
  - `idempotency_key (UNIQUE), provider_reference, webhook_payload_json, expires_at`.
- **`electronic_invoices`:**
  - `id, restaurant_id, branch_id, table_session_id, doc_type (ELECTRONIC_POS|FEV|CREDIT_NOTE), customer_doc_type, customer_doc_number, customer_name, customer_email`
  - `subtotal_base_cop, discount_cop, impoconsumo_cop, vat_cop, tip_cop, total_cop`
  - `provider (SIIGO|ALEGRA|DATAICO), dian_status (QUEUED|SENT|ACCEPTED|DIAN_PENDING_RETRY|ERROR), cufe_cude, pdf_url, reference_invoice_id`.
- **`audit_logs` (Inmutable / Append-Only):**
  - `id, restaurant_id, branch_id, actor_user_id, actor_role, action (ITEM_CANCELLED|COMPLIMENTARY|MANUAL_DISCOUNT|SESSION_MOVED|CASH_CLOSE|CREDIT_NOTE), entity_type, entity_id, reason, metadata_json, created_at`.

---

## 4. Flujos Críticos de Seguridad y Concurrencia

### 4.1 Doble Candado para QR de Mesa (`US-03`)
1. El cliente escanea `https://app.dominio.com/m/{code_token}`.
2. El servidor resuelve `table_id` y verifica si existe una `TableSession` `OPEN`:
   - Si está `AVAILABLE` y el comercio exige validación de recepción: muestra mensaje de espera o solicita abrir mesa.
   - Si existe sesión `OPEN` (o al crearse): pide el **PIN de visita de 4 dígitos** (entregado al sentarse o visible en recepción) *o* solicita aprobación en 1 clic del primer dispositivo/recepción.
3. Validado el PIN, el backend emite un **Session JWT efímero** (firmado con `table_session_id`, `table_id`, `restaurant_id`, `branch_id`, `device_id`) guardado en cookie `HttpOnly` / header seguro.
4. Al pasar la sesión a `CLOSED`, se invalida la sesión en Redis inmediatamente (`DEL session:{id}`); cualquier petición posterior con ese token devuelve `401 Session Expired`.

### 4.2 Concurrencia en Carrito Colaborativo y Rondas (`US-09`, `US-10`)
- El carrito borrador vive en **Redis** (`cart:{table_session_id}`) con un campo `version`.
- Cada edición (`ADD_ITEM`, `UPDATE_QTY`, `REMOVE_ITEM`) incrementa `version` atómicamente (Lua script o `WATCH/MULTI` en Redis) y emite el delta/estado por Socket.IO.
- Al pulsar **"Confirmar Ronda"**, el cliente envía `{ expected_cart_version, idempotency_key }`:
  1. Si `expected_cart_version !== current_version`, se rechaza (`409 Conflict`) y se resincroniza el carrito en pantalla antes de pedir.
  2. Dentro de una **transacción ACID en PostgreSQL**, el servidor verifica disponibilidad y descuenta `stock_quantity` (con `UPDATE ... WHERE stock_quantity >= qty` o bloqueo `SELECT FOR UPDATE`), calcula precios/descuentos vigentes, crea `OrderRound` + `OrderItem`s, limpia el carrito en Redis e incrementa `cart_version`.
  3. Solo tras el `COMMIT` de PostgreSQL se publican los eventos hacia KDS y Recepción.

### 4.3 Prevención de Doble Cobro en Pagos Asíncronos (`US-17`, `US-19`)
- **Saldo disponible real para iniciar pago:**  
  `available_to_pay = total_pending_balance - SUM(payments WHERE status = 'VERIFYING')`
- Cuando un usuario inicia Nequi/PSE por `$50.000 COP`, esa transacción pasa a `VERIFYING` (con TTL de 10 minutos) bloqueando esos `$50.000` para otros dispositivos de la mesa.
- Al recibir el **Webhook de Wompi/Mercado Pago**:
  1. Se verifica firma criptográfica **HMAC-SHA256** con el secreto del webhook.
  2. Se consulta la transacción por `provider_reference` / `idempotency_key` dentro de transacción ACID (`SELECT FOR UPDATE`).
  3. Si ya fue procesada (`APPROVED` o `REJECTED`), se responde `200 OK` idempotente sin volver a descontar saldo.
  4. Si `APPROVED`, pasa de `VERIFYING → APPROVED`, recalcula `balance_cop` y, si `balance_cop === 0`, cierra la `TableSession`, pasa la mesa a `CLEANING` y encola en `BullMQ` la emisión del documento DIAN.

---

## 5. Contratos de Tiempo Real (Socket.IO + Redis Adapter)

### Salas (*Rooms*) Estandarizadas
- `tenant:{restaurant_id}:branch:{branch_id}:reception` — Panel Recepción / Caja.
- `tenant:{restaurant_id}:branch:{branch_id}:kds:{station}` — Pantallas Cocina/Barra según estación.
- `tenant:{restaurant_id}:branch:{branch_id}:waiters` — Vista móvil de meseros.
- `tenant:{restaurant_id}:branch:{branch_id}:public_map` — Clientes viendo el mapa 3D de disponibilidad.
- `session:{table_session_id}` — Dispositivos validados de una mesa (carrito colaborativo + seguimiento de rondas + pagos).

### Eventos Principales
| Evento | Origen → Destino | Payload Clave |
|---|---|---|
| `table:status_changed` | Backend → `reception`, `waiters`, `public_map` | `{ table_id, status, updated_at }` (al mapa público solo se envía estado público sanitizado) |
| `cart:updated` | Backend → `session:{id}` | `{ cart_version, items, subtotal_cop }` |
| `order:round_created` | Backend → `kds:{station}`, `reception`, `session:{id}` | `{ order_round_id, table_number, round_number, items_for_station }` |
| `order:item_status_changed` | Backend → `kds:{station}`, `waiters`, `reception`, `session:{id}` | `{ order_item_id, status, cancel_reason? }` |
| `waiter:assistance_requested` | Backend → `waiters`, `reception` | `{ table_number, request_type, created_at }` |
| `menu:availability_changed` | Backend → `public_map`, todos los `session` del local | `{ menu_item_id, is_available, stock_quantity? }` |
| `payment:updated` | Backend → `session:{id}`, `reception` | `{ transaction_id, status, balance_cop, session_status }` |

---

## 6. Resiliencia en Operación Local (KDS, PWA y Red)

1. **Tablets de Cocina / Barra (KDS):**
   - Al abrir la pantalla KDS se muestra un botón inicial **"Iniciar Turno / Activar Sonido"** para cumplir políticas de audio del navegador y activar `navigator.wakeLock.request('screen')`.
   - Si el WebSocket pierde conexión por `> 10 segundos`, aparece un banner rojo persistente en la parte superior; al reconectar, el cliente ejecuta `GET /api/kds/snapshot?station=...` para resincronizar el estado completo sin perder tickets intermedios.
2. **Caché PWA Segura ("Menú Primero" sin datos obsoletos):**
   - Assets estáticos (`JS`, `CSS`, fuentes, entorno 3D `.glb`, fotos) usan estrategia `Cache-First` / CDN con hash de versión.
   - Endpoints de disponibilidad, precios, carrito y estado de mesas usan **`Network-Only`** (o `Network-First` con invalidación por WebSocket) para evitar mostrar platos agotados como disponibles.
3. **Contingencia de Internet e Impresión Térmica:**
   - Para locales con Wi-Fi inestable se recomienda router con respaldo 4G/LTE (*failover* WAN) en caja.
   - La tirilla térmica 80mm y los tickets de respaldo operan mediante un puente local ligero (ESC/POS por WebUSB o agente Node local en la caja) alimentado por los datos locales en pantalla si hay caída externa momentánea.
