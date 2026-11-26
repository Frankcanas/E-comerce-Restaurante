# 02 • Épicas e Historias de Usuario (Backlog Ágil v2)

> **Total Épicas:** 6 Épicas Principales  
> **Total Historias (US):** 26 Historias Detalladas (`US-01` a `US-22` refinadas + `US-23` a `US-26` nuevas)  
> **Total Story Points:** 183 pts (escala Fibonacci)  
> **Priorización:** Alta / Media / Baja

---

## Resumen del Backlog v2

| ID Épica | Nombre de la Épica | Historias Incluidas | Puntos | Fases Objetivo |
|---|---|---|---|---|
| **EP-01** | Salón Real, Mesas, Reservas y Mapa 3D Interactivo | `US-01, US-02, US-03, US-04, US-23, US-25` | 44 pts | Fase 1 y Fase 2 |
| **EP-02** | Menú Digital QR, Stock en Vivo, Tiempos y Descuentos | `US-05, US-06, US-07, US-08` | 26 pts | Fase 1, Fase 2 y Fase 3 |
| **EP-03** | Pedidos por Rondas, Cuenta Abierta y Carrito Colaborativo | `US-09, US-10, US-11` | 19 pts | Fase 1 y Fase 2 |
| **EP-04** | Pantalla de Cocina/Barra (KDS), Anulaciones y Logística | `US-12, US-13, US-14, US-15, US-24` | 29 pts | Fase 1 |
| **EP-05** | Recepción/Caja, Pagos Híbridos Colombia y Facturación DIAN | `US-16, US-17, US-18, US-19, US-20, US-26` | 52 pts | Fase 1 y Fase 3 |
| **EP-06** | Seguridad, Control de Acceso y Analítica Gerencial | `US-21, US-22` | 13 pts | Fase 1 y Fase 4 |

---

## EP-01: Salón Real, Mesas, Reservas y Mapa 3D Interactivo

### US-01: Editor Visual de Mesas Reales y Generación de QR `[ALTA | 8 PTS | Fase 1 (2D+QR) / Fase 2 (3D)]`
**Como** administrador del restaurante, **quiero** crear y ubicar las mesas reales (número, capacidad, forma y zona: terraza/salón) en un plano configurable y descargar su código QR opaco único, **para** que el sistema refleje fielmente mi local físico.

**Criterios de Aceptación:**
- Permite crear, editar, mover, rotar, definir forma/capacidad y desactivar mesas por zona (`Salón`, `Terraza`, `Barra`, etc.).
- Cada mesa genera una URL con código opaco/firmado (`table_code`) descargable en QR (`PNG`, `SVG` y `PDF` listo para imprimir).
- Los cambios se guardan como metadatos JSON en BD/Redis (sin re-exportar `.glb`) y actualizan inmediatamente el panel de recepción y el mapa 3D del cliente.

### US-02: Visor 3D del Restaurante con Disponibilidad en Tiempo Real `[MEDIA | 13 PTS | Fase 2]`
**Como** cliente que entra por el QR de entrada o web, **quiero** ver un modelo 3D interactivo del restaurante con las mesas reales y su estado actual, **para** saber si hay cupo, elegir dónde sentarme o solicitar una reserva.

**Criterios de Aceptación:**
- El mapa 3D representa claramente los estados públicos: **Verde** (`AVAILABLE`), **Amarillo** (`RESERVED`) y **Rojo** (`OCCUPIED`, `PAYMENT_PENDING`, `CLEANING` o `MERGED` mostrados como no disponibles).
- Permite rotar, hacer zoom y tocar una mesa para ver número/nombre, capacidad y zona.
- El visor carga bajo demanda (*Lazy Loading*) sin bloquear la carga rápida del menú, con peso total de assets 3D `< 500 KB` usando instanciación (`InstancedMesh`) y compresión Draco en el entorno base.
- Todo cambio de estado en recepción se refleja en el mapa en `< 2 segundos` vía WebSockets.

### US-03: Identificación Automática de Mesa y Sesión Antifraude `[ALTA | 8 PTS | Fase 1]`
**Como** restaurante, **quiero** que al escanear el QR pegado en la mesa el sistema identifique automáticamente la mesa y exija validación de sesión activa de visita, **para** evitar pedidos equivocados o ataques desde QRs fotografiados previamente.

**Criterios de Aceptación:**
- Al escanear el QR de una mesa, el identificador de mesa queda bloqueado en el encabezado (no editable ni intercambiable por el usuario).
- **Doble candado por visita:** cada apertura genera un `table_session_id` y un **PIN rotativo de 4 dígitos** (configurable a modo *PIN obligatorio en mesa* o *Aprobación en 1 clic del primer pedido en Recepción*). Sin validar el PIN/aprobación, ningún dispositivo externo puede ver el carrito activo ni enviar comandas, aunque la mesa ya esté ocupada por otro cliente.
- Una vez validado, el navegador recibe un token de sesión efímero que expira automáticamente al cerrarse la cuenta (`CLEANING`).
- Incluye *rate-limiting* por IP y por sesión para bloquear spam de intentos de PIN o pedidos.

### US-04: Unión Temporal de Mesas en Recepción `[BAJA | 5 PTS | Fase 2]`
**Como** recepcionista, **quiero** unir temporalmente dos o más mesas (ej. Mesa 2 + Mesa 3) para grupos grandes, **para** consolidar todo su consumo en una sola cuenta abierta.

**Criterios de Aceptación:**
- Desde el panel de recepción puedo agrupar mesas en estado `AVAILABLE` bajo una mesa/sesión maestra (`MERGED`).
- Escanear cualquiera de los QR de las mesas unidas (con el PIN de la sesión maestra) dirige al mismo carrito y cuenta compartida.
- Al cerrar y pagar la cuenta, todas las mesas pasan a `CLEANING` y al limpiarse vuelven a su estado individual original.

### US-23 *(Nueva)*: Reserva de Mesa desde Mapa 3D y Gestión de Check-in / No-Show `[MEDIA | 5 PTS | Fase 2]`
**Como** cliente y recepcionista, **quiero** crear reservas sobre una mesa/zona disponible para una fecha y hora futura, y gestionar la llegada o expiración en recepción, **para** asegurar cupo ordenado sin bloquear mesas indefinidamente.

**Criterios de Aceptación:**
- Desde el QR de entrada/web (o manualmente en recepción) se puede solicitar reserva indicando fecha, hora, número de personas, nombre y celular.
- La mesa pasa automáticamente a estado `RESERVED` durante la ventana previa configurable (ej. 60 minutos antes de la hora reservada).
- Recepción puede hacer **Check-in** (cambia `RESERVED → OCCUPIED` abriendo sesión), **Cancelar**, o dejar que expire automáticamente tras la tolerancia de *no-show* configurable (ej. 15 minutos, volviendo a `AVAILABLE`).

### US-25 *(Nueva)*: Traslado de Mesa y Cuentas Independientes en una Mesa `[MEDIA | 5 PTS | Fase 1]`
**Como** recepcionista, **quiero** trasladar una cuenta abierta de una mesa a otra o abrir cuentas separadas dentro de una misma mesa grande, **para** atender cambios por clima o grupos independientes sin re-digitar pedidos.

**Criterios de Aceptación:**
- **Traslado:** Puedo mover una `TableSession` activa de Mesa A a una Mesa B libre conservando rondas, carrito, estado de preparación en KDS y saldo acumulado; Mesa A pasa a `CLEANING` (o `AVAILABLE` si no hubo servicio físico) y Mesa B a `OCCUPIED`.
- **Cuentas separadas:** En una misma mesa física se puede habilitar más de una sesión/sub-cuenta activa con su propio PIN de visita, sin mezclar carritos ni cobros.

---

## EP-02: Menú Digital QR, Stock en Vivo, Tiempos y Descuentos

### US-05: Menú Interactivo Rápido con Precios en COP, Impuestos y Variantes `[ALTA | 8 PTS | Fase 1]`
**Como** comensal, **quiero** navegar un menú web veloz organizado por categorías con precios claros en pesos colombianos (`COP`), fotos, alérgenos y personalización, **para** elegir fácilmente sin instalar ninguna app.

**Criterios de Aceptación:**
- El menú inicial carga en `< 1.5 segundos` en red móvil 4G (SSR/ISR + imágenes WebP/AVIF).
- Soporta modificadores obligatorios y opcionales (ej. término de la carne, adiciones con costo extra, notas *"sin cebolla"*).
- Indica claramente si los precios incluyen impuestos (Impoconsumo 8% / IVA 19% / Exento) conforme a la configuración del comercio.

### US-06: Cálculo Dinámico de Tiempo Estimado de Preparación `[MEDIA | 5 PTS | Fase 2]`
**Como** comensal, **quiero** ver un tiempo aproximado realista de cuánto tardará mi plato antes de pedirlo, **para** decidir con tranquilidad según mi tiempo disponible.

**Criterios de Aceptación:**
- Cada producto tiene un tiempo base configurado por el administrador (ej. 12 min) y una estación destino.
- El backend ajusta dinámicamente el rango estimado (ej. `"18 - 25 min"`) según la carga de ítems activos pendientes en esa estación de cocina/barra.

### US-07: Control de Disponibilidad y Stock en Tiempo Real `[ALTA | 5 PTS | Fase 1]`
**Como** jefe de cocina o administrador, **quiero** marcar un plato como `"Agotado"` en 1 clic (o definir un cupo diario limitado), **para** evitar que las mesas pidan platos sin inventario.

**Criterios de Aceptación:**
- Al desactivar un plato en KDS o Admin, en `< 2 segundos` aparece como `"Agotado"` en todos los QR abiertos (sin servir datos obsoletos de caché PWA).
- Opcionalmente soporta `stock_quantity` por producto; al confirmar una ronda, el backend descuenta atómicamente en BD dentro de una transacción y marca agotado al llegar a `0`.
- Si un comensal ya tenía el producto en su carrito borrador antes de agotarse, el backend rechaza la confirmación indicando exactamente qué ítem se agotó para que lo retire o reemplace.

### US-08: Motor de Descuentos, Combos y Happy Hour (Server-Side) `[MEDIA | 8 PTS | Fase 3]`
**Como** administrador, **quiero** configurar cupones, combos y descuentos automáticos por franja horaria (Happy Hour), **para** incentivar ventas sin riesgo de manipulación de precios desde el cliente.

**Criterios de Aceptación:**
- Soporta descuentos por porcentaje o monto fijo, franjas horarias/días (hora oficial `America/Bogota`) y cupones con vigencia y límite de usos.
- El cliente puede aplicar un cupón en su carrito o al cierre, visualizando el desglose inmediato.
- Todo cálculo de precios, descuentos e impuestos se recalcula obligatoriamente en el backend.

---

## EP-03: Pedidos por Rondas, Cuenta Abierta y Carrito Colaborativo

### US-09: Envío de Comandas por Rondas a Cuenta Abierta `[ALTA | 8 PTS | Fase 1]`
**Como** cliente en mesa, **quiero** enviar mis pedidos por rondas (bebidas primero, luego platos fuertes, luego adiciones) acumulándolos en una misma cuenta, **para** pagar todo al final como en un restaurante tradicional.

**Criterios de Aceptación:**
- Al confirmar, se valida `Idempotency-Key` en el backend (evitando duplicados por doble toque o reconexión de red) y se crea una nueva `OrderRound` ligada a la `TableSession`.
- Solo se envían `product_id`, `quantity`, `modifiers` y `notes`; el servidor resuelve precios vigentes en BD y congela el precio histórico del ítem en esa ronda.
- La pestaña `"Mi Cuenta"` muestra el historial de todas las rondas, estado por plato, subtotal, impuestos estimados y saldo acumulado.

### US-10: Carrito Colaborativo en Tiempo Real por Mesa `[MEDIA | 8 PTS | Fase 2]`
**Como** grupo de amigos en la misma mesa, **quiero** que al validar nuestra sesión de mesa veamos el carrito compartido y quién agregó cada ítem, **para** coordinar el pedido y dividir la cuenta fácilmente.

**Criterios de Aceptación:**
- Al ingresar a la sesión válida de la mesa, cada usuario registra un alias corto (ej. `"Carlos"`) y se une a la sala WebSocket de esa `TableSession`.
- Los cambios en el carrito borrador se sincronizan en vivo entre los dispositivos de la mesa.
- El carrito usa **versión optimista (`cart_version`)** para prevenir condiciones de carrera o envíos dobles si dos usuarios confirman a la vez; al confirmar uno, el carrito se limpia para todos y muestra la nueva ronda enviada.
- Cada ítem conserva el `participant_alias` de quien lo agregó para facilitar la división por ítems al momento de pagar.

### US-11: Botones Rápidos de Asistencia en Mesa `[BAJA | 3 PTS | Fase 2]`
**Como** comensal, **quiero** botones rápidos para llamar al mesero o pedir servilletas/cubiertos, **para** recibir atención inmediata y discreta.

**Criterios de Aceptación:**
- Opciones predefinidas: `"Llamar al mesero"`, `"Cubiertos / Servilletas"`, `"Limpiar mesa"`.
- Dispara alerta sonora/visual al mesero asignado con *cooldown* anti-spam en servidor (ej. 60 segundos entre alertas del mismo tipo por sesión).

---

## EP-04: Pantalla de Cocina/Barra (KDS), Anulaciones y Logística

### US-12: Enrutamiento Automático de Comandas (Cocina vs. Barra) `[ALTA | 8 PTS | Fase 1]`
**Como** sistema de producción, **quiero** separar automáticamente los ítems de cada ronda hacia su estación de preparación, **para** que Cocina y Barra trabajen en paralelo sin confusiones.

**Criterios de Aceptación:**
- Cada categoría/producto del menú define su estación destino (`COCINA_CALIENTE`, `COCINA_FRIA`, `BARRA`, `POSTRES`).
- Una misma ronda del cliente genera sub-tickets por estación manteniendo visible el número de Mesa, número de Ronda y referencia cruzada si hay platos en otras estaciones.

### US-13: Tablero KDS en Tiempo Real con Semáforo, Wake Lock y Audio `[ALTA | 8 PTS | Fase 1]`
**Como** cocinero o barman, **quiero** ver los sub-tickets ordenados cronológicamente con cronómetro, alertas visuales/sonoras y notas resaltadas, **para** priorizar platos sin que la pantalla se apague ni pierda pedidos.

**Criterios de Aceptación:**
- Tarjeta con: Mesa, Hora, Ronda, Ítems, Modificadores/Alergias en color destacado.
- Semáforo en vivo según tiempo objetivo de la estación: **Verde** (`< 75%`), **Amarillo** (`75% - 100%`), **Rojo** (`> 100%` del tiempo estimado).
- Botones táctiles grandes en un toque: `"En Preparación"` y `"Listo para Entregar"`.
- **Resiliencia en tablet:** botón de inicio de turno para desbloquear audio del navegador (`autoplay policy`), uso de **Wake Lock API** para mantener pantalla encendida, banner de alerta si el WebSocket lleva `> 10 segundos` desconectado y resincronización completa automática al volver la red.

### US-14: Vista Simplificada de Entregas para el Mesero `[ALTA | 5 PTS | Fase 1]`
**Como** mesero, **quiero** una vista móvil simple que me avise qué platos están listos para recoger, qué mesas pidieron asistencia o cuenta física y qué mesas están por limpiar, **para** optimizar recorridos en el salón.

**Criterios de Aceptación:**
- Al marcar cocina/barra un sub-ticket o ítem como `"Listo para Entregar"`, aparece en la cola del mesero con Mesa y estación de recogida.
- El mesero marca `"Entregado en Mesa"` al servirlo, actualizando en vivo el seguimiento en el celular del cliente.
- Permite marcar mesas en estado `CLEANING` como `"Limpia"` (`CLEANING → AVAILABLE`).

### US-15: Seguimiento en Vivo del Pedido en el Celular del Cliente `[MEDIA | 3 PTS | Fase 1]`
**Como** cliente, **quiero** ver en mi celular el estado real de cada ronda enviada, **para** reducir la incertidumbre mientras espero.

**Criterios de Aceptación:**
- Línea de tiempo en vivo por ronda/estación: `Recibido → En preparación → Listo para servir → Entregado` (y estado `Anulado` si hubo anulación en recepción).
- Actualización automática vía WebSocket sin recargar la página.

### US-24 *(Nueva)*: Anulación de Ítems en Comanda y Cortesías con Auditoría `[ALTA | 5 PTS | Fase 1]`
**Como** recepcionista o administrador, **quiero** anular un ítem de una ronda ya enviada o marcarlo como cortesía por un motivo justificado, **para** corregir errores operativos reales manteniendo control antifraude.

**Criterios de Aceptación:**
- Solo roles autorizados (`ADMIN`, `RECEPTION`) pueden anular ítems ya comandados o aplicar cortesías/descuentos manuales.
- Exige seleccionar o escribir un motivo obligatorio (ej. *"Error del cliente"*, *"Demora excesiva"*, *"Producto en mal estado"*).
- Si el ítem sigue en KDS (`Recibido` o `En preparación`), se actualiza en vivo como **CANCELADO** con alerta visual para detener su preparación.
- Recalcula automáticamente el saldo de la `TableSession` y guarda registro inmutable en `audit_logs` (usuario, rol, fecha/hora, ítem, valor y motivo).

---

## EP-05: Recepción/Caja, Pagos Híbridos Colombia y Facturación DIAN

### US-16: Panel de Recepción con Estado Vivo de Mesas y Validación `[ALTA | 8 PTS | Fase 1]`
**Como** recepcionista/cajero, **quiero** gestionar todas las mesas del local en tiempo real, ver su PIN de visita, aprobar aperturas y supervisar cuentas acumuladas, **para** tener control total del salón y de la caja.

**Criterios de Aceptación:**
- Vista de mapa y lista rápida filtrable por los 6 estados (`AVAILABLE`, `RESERVED`, `OCCUPIED`, `PAYMENT_PENDING`, `CLEANING`, `MERGED`).
- Permite abrir/cerrar mesas, generar/regenerar PIN de visita, aprobar pedidos iniciales pendientes, trasladar mesas y consultar el desglose acumulado en vivo.

### US-17: Pago en Línea desde el QR (Pasarela Colombia) `[ALTA | 13 PTS | Fase 3]`
**Como** cliente, **quiero** pagar mi cuenta o mi parte directamente desde el celular usando Nequi, Daviplata, PSE o Tarjeta, **para** irme sin esperar datáfono ni hacer fila en caja.

**Criterios de Aceptación:**
- Integración con pasarela colombiana (Wompi / Mercado Pago) en Sandbox y Producción, enviando valores en centavos exactos cuando la pasarela lo requiera (ej. Wompi: `monto_cop * 100`).
- Al iniciar un pago digital (especialmente Nequi/PSE asíncronos), la transacción entra en estado `VERIFYING` reservando temporalmente ese monto en el saldo para evitar dobles pagos concurrentes mientras se espera respuesta (con expiración automática si caduca).
- El backend valida criptográficamente la firma HMAC del Webhook con llave de idempotencia antes de pasar a `APPROVED` y descontar el saldo pendiente.
- Si es rechazado o expirado, el monto reservado se libera automáticamente y el cliente puede reintentar o cambiar a pago físico.

### US-18: Pago en Físico al Final (Efectivo o Datáfono) `[ALTA | 5 PTS | Fase 1 / Fase 3]`
**Como** cliente o cajero, **quiero** solicitar o registrar el pago total o parcial en efectivo o datáfono físico, **para** concluir el servicio con cálculo exacto de devuelta y conciliación de caja.

**Criterios de Aceptación:**
- Cuando el cliente elige `"Pago en Físico (Efectivo / Datáfono)"` desde el QR, la mesa pasa a estado `PAYMENT_PENDING` y notifica a Recepción y Mesero con monto exacto, propina elegida y método.
- Recepción confirma el ingreso del dinero en caja (con calculadora de devuelta para efectivo y soporte de redondeo configurable a `$50 / $100 COP`).
- Al llegar el saldo pendiente a `$0 COP`, la sesión cierra y la mesa pasa a `CLEANING`.

### US-19: Propina Voluntaria Legal y División de Cuenta / Pago Mixto `[MEDIA | 8 PTS | Fase 3]`
**Como** grupo de comensales, **quiero** decidir la propina voluntaria y dividir la cuenta (en partes iguales, por ítems o abono libre) combinando pagos en línea y en físico, **para** liquidar cómodamente la mesa entre varios.

**Criterios de Aceptación:**
- Selector explícito de propina voluntaria (`0%`, `10%` sugerido, o monto/porcentaje personalizado) acompañado del aviso legal exigido por la Ley 1935 de 2018.
- La propina se calcula sobre la base configurada sin generar IVA ni Impoconsumo sobre ella.
- Modos de pago soportados: `"Pagar total"`, `"Dividir en N partes iguales"` (asignando el residuo en pesos a la última fracción), `"Seleccionar mis ítems"` (agrupados por alias) y `"Abonar monto"`.
- Cada abono aprobado (digital o físico) descuenta del saldo pendiente hasta llegar a `$0 COP`.

### US-20: Generación de Pre-Cuenta y Facturación Electrónica DIAN `[ALTA | 13 PTS | Fase 3]`
**Como** cliente y restaurante en Colombia, **quiero** generar la pre-cuenta detallada y emitir automáticamente el Documento Equivalente Electrónico POS o Factura Electrónica de Venta al cerrar la cuenta, **para** cumplir con la normativa DIAN.

**Criterios de Aceptación:**
- Captura ágil de **Consumidor Final (`222222222222`)** en 1 clic o datos fiscales completos (Tipo Doc, NIT/Cédula, Razón Social, Correo) eligiendo entre `ELECTRONIC_POS` o `FEV`.
- Desglosa correctamente por línea: subtotal base gravable (con desglose inverso cuando el menú es impuesto incluido), descuentos, Impoconsumo (`8%`), IVA (`19%` / `5%`), Exentos y Propina Voluntaria.
- En pagos mixtos/divididos aplica la política configurada (por defecto 1 documento consolidado al llegar el saldo a `$0 COP`; opcionalmente documentos separados por pagador sin duplicar ítems facturados).
- Patrón adaptador `DIANProvider` (Siigo / Alegra / Dataico) + generación de PDF y formato tirilla térmica 80mm.

### US-26 *(Nueva)*: Nota Crédito y Cola de Contingencia DIAN `[MEDIA | 5 PTS | Fase 3]`
**Como** administrador/cajero, **quiero** que las fallas momentáneas del proveedor DIAN no bloqueen la salida del cliente y poder emitir Notas Crédito ante devoluciones o errores post-cierre, **para** mantener continuidad operativa y fiscal.

**Criterios de Aceptación:**
- El envío fiscal se ejecuta de forma asíncrona en cola `BullMQ` con reintentos exponenciales (no bloquea el cierre de mesa en caja).
- Si tras agotar reintentos el proveedor sigue caído, la factura queda marcada en estado `DIAN_PENDING_RETRY` con alerta visible en el Panel Admin y botón de reenvío manual.
- Recepción/Admin puede emitir una **Nota Crédito** total o parcial referenciando el CUFE/CUDE del documento original, quedando registrada en `audit_logs`.

---

## EP-06: Seguridad, Control de Acceso y Analítica Gerencial

### US-21: Autenticación y Roles Operativos (RBAC) `[ALTA | 5 PTS | Fase 1]`
**Como** dueño del restaurante, **quiero** cuentas diferenciadas por rol (`Admin`, `Recepción/Caja`, `Cocina/Barra`, `Mesero`) aisladas por restaurante y sede, **para** proteger la operación y los datos de cada local.

**Criterios de Aceptación:**
- Login seguro con JWT + hash de contraseñas (`Argon2` o `bcrypt`), con soporte opcional de PIN rápido de empleado para cambio de turno en tablets compartidas.
- Todas las consultas y mutaciones filtran estrictamente por `restaurant_id` y `branch_id` del usuario autenticado (aislamiento Multi-Tenant).
- Autorización estricta en backend: solo `ADMIN` edita catálogo/precios/descuentos/mapa; solo `ADMIN`/`RECEPTION` registra cierres de caja, anulaciones y Notas Crédito.

### US-22: Dashboard Analítico de Ventas, Impuestos, Propinas y Cocina `[MEDIA | 8 PTS | Fase 4]`
**Como** gerente/administrador, **quiero** consultar reportes detallados por rango de fechas y sede, **para** cuadrar caja real, repartir propinas y optimizar personal e inventario.

**Criterios de Aceptación:**
- Filtros por fecha, sede y turno discriminando: **Venta Neta** (sin impuestos ni propina), **Impoconsumo / IVA recaudado**, **Total por método de pago** (Nequi/PSE/Tarjeta/Efectivo/Datáfono), **Propinas discriminadas** (Efectivo vs. Digital) y **Resumen de Anulaciones/Cortesías**.
- Top 10 platos más vendidos, horas pico, rotación promedio de mesas y tiempo real promedio por estación de cocina (desde comanda hasta entrega).
- Exportación de cierre diario de caja a `CSV` y `PDF`.
