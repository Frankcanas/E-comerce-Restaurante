# 01 • Idea de Negocio, Operación Real y Reglas Normativas (v2)

> **País objetivo:** Colombia (`COP`)  
> **Modelo operativo:** Cuenta Abierta por Rondas + Pago Híbrido al Final (En Línea o Físico)  
> **Diferenciador:** Menú ultra rápido (`< 1.5s`) + Mapa 3D en Tiempo Real (bajo demanda) + Arquitectura Multi-Tenant SaaS

---

## 1. Propuesta de Valor y Enfoque "Menú Primero"

La plataforma transforma cada mesa física en una terminal conectada en tiempo real con **Cocina, Barra, Mesero y Recepción/Caja**.

- **Comensal:** Escanea sin descargar app, consulta precios claros, disponibilidad real, tiempo dinámico estimado y arma un carrito colaborativo por mesa.
- **Mesero:** Deja de tomar pedidos en papel o digitar comandas en caja; se enfoca en hospitalidad, entrega de platos listos y recolección de loza.
- **Cocina / Barra (KDS):** Recibe sub-tickets separados automáticamente por estación, ordenados con semáforo de tiempos y control inmediato de stock ("Agotado").
- **Recepción / Gerencia:** Administra el salón en vivo, controla aperturas seguras de mesa, concilia pagos híbridos/mixtos, emite facturación electrónica DIAN y analiza métricas reales de operación.

---

## 2. Resolución de Riesgos Críticos de Negocio (Actualizado)

| Riesgo | Problema en Operación Real | Solución Corregida (v2) |
|---|---|---|
| **QR de Mesa vs. Mapa 3D** | Un cliente ya sentado podría elegir otra mesa en el mapa 3D y enviar comida a otro grupo. | Dos modos estrictamente separados: **QR de Mesa** (bloquea la sesión a esa mesa) y **QR de Entrada / Web** (solo consulta de carta, disponibilidad 3D y solicitud de reserva). |
| **QR estático fotografiado** | Un tercero toma foto del QR impreso e intenta inyectar pedidos falsos cuando la mesa está libre **o cuando otra familia la está usando**. | **Doble candado:** cada apertura de mesa genera un `table_session_id` en Redis/BD con un **PIN de visita de 4 dígitos** (o aprobación en 1 clic por recepción). El navegador recibe un **Session Token efímero** que expira automáticamente al cerrar la cuenta. |
| **Pesadez del 3D en 4G** | Descargar una escena 3D pesada bloquea la carta en celulares con baja señal. | Carga **Menú Primero (`< 1.5s`)** en SSR/ISR. El visor 3D (Three.js + R3F) se carga por *lazy loading* solo al abrir la pestaña de Salón, usando un plano base ligero + mesas instanciadas vía JSON (`< 500 KB` totales). |
| **Múltiples rondas vs. Una factura** | Los clientes piden bebidas, luego fuertes y luego adiciones; emitir factura por cada clic rompe la contabilidad. | Separación estricta de entidades: **Carrito Borrador** → **Ronda/Comanda (`OrderRound`)** → **Cuenta Abierta (`TableSession`)** → **Transacciones de Pago** → **Documento Fiscal Final (DIAN)**. |
| **Tiempos fijos falsos** | Mostrar siempre "15 min" con 12 mesas en cola causa quejas. | **Tiempo Dinámico:** `Tiempo Base del Producto + Factor de Carga Activa en la Estación Destino`, mostrado como rango realista (ej. `18 - 25 min`). |
| **Doble envío en carrito compartido** | Dos amigos en la misma mesa pulsan "Enviar pedido" al mismo tiempo. | Control optimista con `cart_version` + `Idempotency-Key` por ronda y bloqueo visual sincronizado durante la confirmación. |

---

## 3. Máquina de Estados Unificada de Mesas

Para eliminar contradicciones entre el Visor 3D del cliente, el Panel de Recepción y la Vista del Mesero, todas las mesas operan sobre **6 estados canónicos**:

| Estado Canónico | Significado Operativo | Vista Recepción / Mesero (Color e Icono) | Vista Mapa 3D Cliente Público |
|---|---|---|---|
| `AVAILABLE` (Libre) | Mesa limpia y sin sesión ni reserva activa inmediata. | Verde | Verde (Disponible) |
| `RESERVED` (Reservada) | Mesa bloqueada por una reserva confirmada dentro de su ventana previa (ej. 60 min antes). | Amarillo / Ámbar | Amarillo (Reservada) |
| `OCCUPIED` (Ocupada) | Mesa con `TableSession` activa y comensales consumiendo. | Rojo | Rojo (Ocupada) |
| `PAYMENT_PENDING` (Esperando Pago) | Cliente solicitó cuenta en físico o tiene un pago digital en curso (`VERIFYING`). | Naranja / Azul | Rojo (Ocupada / No disponible) |
| `CLEANING` (Por Limpiar) | Cuenta cerrada y pagada; pendiente de recolección y limpieza para volver a `AVAILABLE`. | Gris / Celeste | Rojo o Gris (No disponible) |
| `MERGED` (Unida) | Mesa física acoplada temporalmente a una mesa maestra (grupo grande). | Enlazada visualmente a la mesa maestra | Se muestra ocupada/agrupada junto a la maestra |

### Reglas de Transición de Mesa
- `AVAILABLE` → `OCCUPIED` (apertura manual o validación del primer pedido) o `RESERVED` (inicio de ventana de reserva).
- `RESERVED` → `OCCUPIED` (check-in del cliente en recepción) o `AVAILABLE` (expiración automática por *no-show* tras la tolerancia configurada, ej. 15 min).
- `OCCUPIED` → `PAYMENT_PENDING` (al solicitar cierre en efectivo/datáfono o iniciar checkout).
- `PAYMENT_PENDING` → `OCCUPIED` (si el cliente decide agregar otra ronda antes de liquidar el pago) o `CLEANING` (al llegar el saldo pendiente a `$0 COP`).
- `CLEANING` → `AVAILABLE` (confirmación en 1 toque por Mesero o Recepción).

---

## 4. Flujo Operativo Completo y Casos Especiales de Salón

### Flujo Principal (End-to-End)
1. **Llegada / Apertura:** El cliente escanea el QR de mesa (o hace check-in de reserva). Recepción abre la mesa (o valida el PIN/primer pedido) activando la `TableSession`.
2. **Menú y Carrito Colaborativo:** Los comensales ingresan con un alias corto (ej. *"Carlos"*) y agregan platos al carrito compartido en tiempo real.
3. **Envío de Ronda:** Un comensal confirma el carrito. El backend valida precios, descuentos vigentes, disponibilidad/stock y genera sub-tickets automáticos hacia **Cocina Caliente, Cocina Fría, Barra y Postres**.
4. **Producción y Entrega:** KDS avanza de `Recibido → En Preparación → Listo para Servir`. El mesero recibe alerta, entrega en mesa y marca `Entregado`.
5. **Cierre y Facturación:** Al finalizar todas las rondas, el cliente elige **Pago en Línea** (Nequi, Daviplata, PSE, Tarjeta) o **Pago Físico** (Efectivo, Datáfono), define propina voluntaria, puede dividir la cuenta o hacer pagos mixtos y, al completarse el saldo (`$0 COP`), recibe su comprobante/factura DIAN.

### Casos Especiales Obligatorios Cubiertos en v2
- **Unión de Mesas (`US-04`):** Permite agrupar 2 o más mesas libres bajo una sola cuenta maestra (al cerrar, regresan a estado individual).
- **Traslado de Mesa (`US-25`):** Permite mover una sesión activa completa (rondas, carrito, saldo) de Mesa A a Mesa B manteniendo la trazabilidad.
- **Cuentas Independientes en una Mesa (`US-25`):** Permite abrir más de una sub-cuenta en mesas grandes compartidas por grupos distintos.
- **Anulaciones y Cortesías (`US-24`):** Solo Recepción/Admin puede anular un ítem ya comandado o aplicar descuento/cortesía manual, exigiendo motivo obligatorio en `Audit Log` y notificando al KDS si el plato aún está en preparación.

---

## 5. Reglas de Negocio y Normativa en Colombia

### 5.1 Motor de Impuestos y Precios (Backend-Only)
1. **Moneda:** Pesos Colombianos (`COP`). Todos los precios del catálogo y totales finales se operan con precisión exacta en servidor (el cliente jamás envía precios ni porcentajes).
2. **Tipos de Impuesto por Producto:** Cada producto define su régimen tributario aplicable:
   - `IMPOCONSUMO_8` (8% — regla general para restaurantes y bares bajo Impuesto Nacional al Consumo).
   - `IVA_19` / `IVA_5` (productos gravados con IVA, franquicias o artículos específicos).
   - `EXEMPT_0` (exentos / excluidos / régimen simple sin responsabilidad según configuración del comercio).
3. **Precios con Impuesto Incluido vs. Más Impuesto:**
   - Configurable por comercio/producto (`tax_included: boolean`).
   - En Colombia es estándar mostrar precios al consumidor con impuesto incluido. Cuando `tax_included = true`, el servidor calcula el desglose inverso para la DIAN sin sumar el impuesto dos veces:
     - `base_gravable = precio_con_impuesto / (1 + tasa)`
     - `valor_impuesto = precio_con_impuesto - base_gravable`
4. **Descuentos y Happy Hour (`100% Backend`):**
   - Cupones, combos y franjas horarias se validan y recalculan en servidor usando la hora oficial del servidor (`America/Bogota`, UTC-5) antes de generar impuestos y propina.

### 5.2 Propina Voluntaria (Ley 1935 de 2018 / Lineamientos SIC)
- La propina es **estrictamente voluntaria** y editable por el cliente (opciones rápidas: `0%`, `10%` sugerido o monto/porcentaje personalizado).
- **Base de cálculo:** Se sugiere calcularla sobre el **subtotal del consumo antes de impuestos** (o según configuración legal vigente del establecimiento), pero **en ningún caso la propina hace parte de la base gravable de IVA o Impoconsumo**.
- La pantalla de checkout y la pre-cuenta deben mostrar explícitamente el aviso legal de voluntariedad de la propina (posibilidad de aceptarla, modificarla o no pagarla).

### 5.3 Pasarela de Pagos Local (Wompi / Mercado Pago) y Pagos Mixtos
- **Medios digitales:** Nequi, Daviplata, PSE, Tarjetas de Crédito/Débito.
- **Escala de Wompi:** El adaptador de Wompi debe convertir montos exactamente a centavos (`amount_in_cents = monto_cop * 100`).
- **Pagos asíncronos (Nequi / PSE):** Al iniciar un pago digital por un monto `X`, se crea una transacción en estado `VERIFYING` que reserva temporalmente ese monto del saldo disponible para evitar que otro comensal pague exactamente lo mismo mientras llega el Webhook (con timeout de liberación automática si caduca o falla).
- **Validación criptográfica e idempotente:** Solo un Webhook con firma HMAC verificada marca una transacción como `APPROVED` y descuenta el saldo pendiente de la mesa.
- **Redondeo en Efectivo (Pagos divididos):** Al dividir cuentas en `N` partes iguales (ej. `$100.000 / 3`), los centavos/pesos residuales de la división se asignan de forma determinista (ej. a la última fracción) y los pagos en efectivo soportan redondeo configurable (ej. a `$50` o `$100 COP`) dejando registro de la devuelta exacta en caja.

### 5.4 Facturación Electrónica DIAN (Resolución 000165 de 2023 y concordantes)
- **Tipos de documento fiscal soportados:**
  1. **Documento Equivalente Electrónico POS** (operación estándar ágil en mesa/caja).
  2. **Factura Electrónica de Venta (FEV)** (obligatoria cuando el cliente requiere deducción fiscal o supera topes normativos vigentes).
- **Identificación del Adquirente:** Botón de 1 clic para **Consumidor Final** (`222222222222`) o captura de Tipo de Documento, NIT/Cédula, Razón Social/Nombre y Correo Electrónico.
- **Política en Pagos Mixtos / División de Cuenta:**
  - *Regla estándar por defecto:* Se acumulan los abonos parciales (online y físico) en la cuenta abierta y, al llegar el saldo pendiente a `$0 COP`, se emite **un único documento fiscal consolidado** por el total consumido (a Consumidor Final o al titular designado).
  - *Soporte opcional:* Si un comensal exige factura propia con su NIT por los ítems que pagó individualmente, el sistema puede emitir documentos parciales por esos ítems específicos evitando facturar dos veces los mismos ítems ante la DIAN.
- **Notas Crédito y Contingencia:**
  - Si se requiere anular o corregir una cuenta ya transmitida a la DIAN, se dispara una **Nota Crédito** mediante el `DIANProvider` (Siigo, Alegra o Dataico).
  - Si el proveedor tecnológico DIAN presenta latencia o caída temporal, la mesa puede cerrarse operativamente en caja mientras el trabajo queda en cola `BullMQ` con reintentos automáticos y alerta visible en el Panel Admin.

---

## 6. Estrategia de Implementación por Fases (Alineada al Backlog v2)

| Fase | Objetivo Principal | Alcance Incluido | Criterio de Salida / Validación |
|---|---|---|---|
| **Fase 1: Core Operativo (MVP)** | Digitalizar ciclo completo en vivo: QR → Cocina/Barra → Mesero → Recepción (cierre en efectivo/datáfono). | Multi-tenant base en BD, Menú rápido (`< 1.5s`), sesión segura por mesa con PIN/validación, rondas en cuenta abierta, KDS por estación con semáforo y Wake Lock, vista mesero, recepción (con traslado/anulación básica), RBAC. | Prueba piloto en red con pedidos concurrentes reales, reconexión KDS y arqueo de caja sin descuadres. |
| **Fase 2: Mapa 3D y Experiencia** | Diferenciador visual tipo Odoo, reservas y pedido social en grupo. | Editor visual de mesas 3D (JSON + `InstancedMesh`), visor 3D bajo demanda (`< 500 KB`), reservas con ventana/no-show, carrito colaborativo con concurrencia optimista, botones de asistencia y tiempo dinámico real. | Rendimiento fluido (`>= 30 FPS` en mapa, `< 1.5s` en menú) en teléfonos gama media/baja por 4G. |
| **Fase 3: Pagos Colombia y DIAN** | Automatizar recaudo digital, división de cuenta, descuentos y cumplimiento fiscal. | Checkout Wompi/Mercado Pago (Nequi/Daviplata/PSE/Tarjetas) con estado `VERIFYING` y Webhooks HMAC idempotentes, pago mixto, propina voluntaria legal, motor de descuentos backend, adaptador DIAN (POS Electrónico/FEV + Nota Crédito) y tirilla 80mm. | Pruebas en Sandbox y Producción controlada con transacciones aprobadas, rechazadas, expiradas y envío exitoso a proveedor DIAN. |
| **Fase 4: Analítica y Resiliencia** | Escala comercial SaaS, control gerencial y operación ante fallos de red. | Dashboard gerencial (ventas netas, impuestos, propinas por medio, top platos, tiempos reales de cocina, auditoría de anulaciones), puente local de impresión térmica de respaldo, despliegue multi-sede y pruebas de estrés. | Prueba de estrés simulando hora pico con decenas de mesas y múltiples sedes concurrentes. |
