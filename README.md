# GastroQR 3D · Plataforma Gastronómica QR 3D y Gestión Inteligente de Mesas (Colombia)

Plataforma integral en tiempo real para restaurantes en Colombia: Menú QR veloz (`< 1.5s`), Visor y Editor 3D interactivo (`Three.js + R3F + InstancedMesh`), carrito colaborativo por rondas, tablero KDS Cocina/Barra con semáforo, vista móvil para meseros, panel de Recepción/Caja, pagos híbridos (Wompi Sandbox/Producción + Efectivo/Datáfono con redondeo `$50/$100 COP`), propina voluntaria (Ley 1935/2018), facturación electrónica DIAN (`ELECTRONIC_POS` / `FEV` / `Nota Crédito`) y analítica gerencial.

---

## Estructura del Monorepo

- `packages/shared` (`@gastro-qr/shared`): Tipos, máquinas de estado, esquemas `Zod` y calculadora fiscal colombiana (`Impoconsumo 8%`, `IVA 19%/5%`, desglose inverso, propina voluntaria, división exacta en COP y centavos Wompi).
- `apps/api` (`@gastro-qr/api`): API modular `NestJS` + `Socket.IO` + `Prisma` + `Redis/In-Memory` + adaptador `DIANProvider` + pruebas E2E.
- `apps/web` (`@gastro-qr/web`): Frontend `Next.js` (App Router) + `React 19` + `Tailwind CSS` + `Three.js / React Three Fiber`.
- `docs/`: Especificación técnica, auditoría de correcciones `v2`, backlog de 26 historias de usuario y contratos.

---

## Puesta en Marcha Rápida (Modo Local Cero-Dependencias)

El proyecto viene preconfigurado para ejecutarse localmente con **SQLite** y **almacén de caché/colas en memoria** si aún no tienes Docker, PostgreSQL ni Redis instalados.

```powershell
# 1. Instalar dependencias (si no se instalaron previamente)
npm install

# 2. Crear la configuración local (solo la primera vez)
cp .env.example apps/api/.env

# 3. Compilar paquete compartido, crear BD local y cargar datos de prueba
npm run build:shared
npm run db:local:push
npm run db:seed

# 4. Iniciar Backend API (puerto 4000) y Frontend Web (puerto 3000) en terminales separadas
npm run dev:api
npm run dev:web
```

### Modo Producción / Docker (PostgreSQL 16 + Redis 7)

```powershell
docker compose up -d
# Configura DATABASE_URL="postgresql://..." y REDIS_URL="redis://localhost:6379" en apps/api/.env
npm run db:pg:push -w @gastro-qr/api
npm run db:seed
```

---

## Rutas y Credenciales de Demostración

| Módulo | URL | Acceso / Rol |
|---|---|---|
| Portal Principal | `http://localhost:3000/` | Carta destacada, acceso a mesas QR y panel del equipo |
| App Comensal QR (Mesa M1) | `http://localhost:3000/m/mesa-01-salon` | Acceso con nombre y PIN de mesa (`1234` en demo, sin registro de usuario); cronómetro en vivo y pago Wompi / físico |
| Salón 3D + Reservas (Web) | `http://localhost:3000/salon` | Público (sin login) |
| Panel Único del Equipo | `http://localhost:3000/staff` | Un único login que adapta la vista por rol (clave `1234`): |
| — Recepción, Caja, QR, Admin & Wompi | `/staff` (`fran@recepcion.com` / `1234`) | Gestión de mesas, cobro físico, códigos QR LAN, menú, DIAN y credenciales Wompi |
| — Cocina y Barra (KDS) | `/staff` (`fran@cocina.com` / `1234`) | Comandas con semáforo en vivo y agotados 1 clic |
| — Servicio Mesero | `/staff` (`fran@mesero.com` / `1234`) | Platos listos en pase, llamados y limpieza de mesas |
| Healthcheck API | `http://localhost:3000/api/health` | Proxy hacia NestJS `:4000` |

---

## Verificación y Pruebas

```powershell
npm test
npm run build
```
