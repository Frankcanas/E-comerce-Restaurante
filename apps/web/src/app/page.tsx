import Link from 'next/link';
import {
  CalendarCheck,
  Clock,
  CreditCard,
  Flame,
  LayoutGrid,
  MapPin,
  QrCode,
  ShieldCheck,
} from 'lucide-react';

const SIGNATURE_DISHES = [
  {
    name: 'Lomo al Trapo 320g',
    desc: 'Lomo fino envuelto en sal marina y orégano sobre brasas de carbón con papa criolla.',
    price: '$68.000',
    tag: 'Parrilla',
    img: '/images/lomo-trapo.jpg',
  },
  {
    name: 'Costillas en Guayaba BBQ',
    desc: 'Ahumadas 6 horas y glaseadas en salsa artesanal de guayaba y tamarindo.',
    price: '$56.000',
    tag: 'Fuego lento',
    img: '/images/costillas.jpg',
  },
  {
    name: 'Ceviche de Camarón Pacífico',
    desc: 'Leche de tigre de maracuyá, cebolla morada, cilantro fresco y chips de plátano verde.',
    price: '$34.000',
    tag: 'Cocina fría',
    img: '/images/ceviche-pacifico.jpg',
  },
  {
    name: 'Chicharrón en Miel de Panela',
    desc: 'Panceta crocante glaseada en reducción de panela con yuca dorada y limón.',
    price: '$31.000',
    tag: 'Entrada',
    img: '/images/chicharron.jpg',
  },
  {
    name: 'Ajiaco Santafereño',
    desc: 'Tres papas andinas, pollo desmechado, mazorca tierna, guascas, alcaparras y aguacate.',
    price: '$42.000',
    tag: 'Tradición bogotana',
    img: '/images/ajiaco.jpg',
  },
  {
    name: 'Limonada de Coco Cremosa',
    desc: 'Preparada al instante con leche de coco natural, coco tostado y limón tahití.',
    price: '$14.500',
    tag: 'Barra',
    img: '/images/limonada-coco.jpg',
  },
];

export default function HomePage() {
  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1C1612]">
      {/* Navbar Restaurante */}
      <nav className="sticky top-0 z-40 border-b border-[#E8DFD3] bg-[#FAF6F0]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3.5">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#A63A14] text-white shadow-sm">
              <Flame className="h-4 w-4" />
            </span>
            <div>
              <span className="font-display block text-xl font-bold leading-none tracking-tight text-[#1C1612]">
                La Brasa Dorada
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#7D6E60]">
                Zona G · Bogotá
              </span>
            </div>
          </Link>

          <div className="hidden items-center gap-6 text-xs font-semibold text-[#574B40] md:flex">
            <a href="#carta" className="hover:text-[#A63A14]">
              La Carta
            </a>
            <Link href="/salon" className="hover:text-[#A63A14]">
              Salón 3D & Reservas
            </Link>
            <Link href="/m/mesa-01-salon" className="hover:text-[#A63A14]">
              Carta QR (Mesa M1)
            </Link>
            <Link href="/staff" className="hover:text-[#A63A14]">
              Panel Equipo
            </Link>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/m/mesa-01-salon"
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#1C1612] px-4 py-2 text-xs font-bold text-[#FAF6F0] transition hover:bg-[#352A22]"
            >
              <QrCode className="h-3.5 w-3.5 text-[#D97706]" />
              Pedir en Mesa
            </Link>
          </div>
        </div>
      </nav>

      {/* Hero Editorial */}
      <section className="relative overflow-hidden bg-[#18120E]">
        <img
          src="/images/hero-brasa.jpg"
          alt="Salón La Brasa Dorada en Bogotá"
          className="absolute inset-0 h-full w-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#140F0B]/95 via-[#140F0B]/70 to-[#140F0B]/30" />

        <div className="relative mx-auto max-w-6xl px-5 py-20 sm:py-28">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-2 rounded-full border border-[#D97706]/40 bg-[#1C1612]/70 px-3.5 py-1 text-xs font-semibold text-[#FCD34D] backdrop-blur">
              <MapPin className="h-3.5 w-3.5" /> Calle 69A # 5-42 · Zona G, Bogotá
            </p>
            <h1 className="font-display mt-5 text-4xl font-bold leading-[1.05] text-[#FAF6F0] sm:text-6xl">
              Fuego de leña, sabor colombiano y servicio sin esperas.
            </h1>
            <p className="mt-4 max-w-xl text-sm leading-relaxed text-[#E7DDD1] sm:text-base">
              Escanea el QR de tu mesa, ingresa con el PIN de 4 dígitos entregado por el mesero sin
              descargar apps ni crear cuentas, y elige al final si pagas en línea, en efectivo o
              con datáfono.
            </p>

            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/m/mesa-01-salon"
                className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-[#A63A14] px-6 py-3.5 text-sm font-bold text-white shadow-lg transition hover:bg-[#8E300F]"
              >
                <QrCode className="h-4 w-4 text-[#FCD34D]" />
                Abrir Carta Mesa M1 (PIN demo: 1234)
              </Link>
              <Link
                href="/salon"
                className="inline-flex min-h-[46px] items-center gap-2 rounded-full border border-white/25 bg-white/10 px-6 py-3.5 text-sm font-bold text-white backdrop-blur transition hover:bg-white/20"
              >
                <CalendarCheck className="h-4 w-4" />
                Salón 3D & Reservas
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Experiencia */}
      <section className="border-b border-[#E8DFD3] bg-white">
        <div className="mx-auto grid max-w-6xl gap-6 px-5 py-8 sm:grid-cols-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E8DFD3] bg-[#FAF6F0] text-[#A63A14]">
              <LayoutGrid className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-[#1C1612]">Salón 3D en Vivo</h3>
              <p className="mt-0.5 text-xs leading-relaxed text-[#6B5E53]">
                Elige tu mesa favorita en Salón o Terraza viendo disponibilidad real al instante.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E8DFD3] bg-[#FAF6F0] text-[#A63A14]">
              <Clock className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-[#1C1612]">Acceso Ágil con PIN de Mesa</h3>
              <p className="mt-0.5 text-xs leading-relaxed text-[#6B5E53]">
                Sin cuentas ni formularios: solo el PIN de 4 dígitos de tu mesa para ordenar directo
                a parrilla y barra.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E8DFD3] bg-[#FAF6F0] text-[#A63A14]">
              <CreditCard className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-[#1C1612]">Pago Híbrido y Factura</h3>
              <p className="mt-0.5 text-xs leading-relaxed text-[#6B5E53]">
                Paga al final por Nequi/PSE, efectivo o datáfono; pide factura al correo solo si la necesitas.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Platos insignia (fotos únicas sin repetición) */}
      <section id="carta" className="mx-auto max-w-6xl px-5 py-14">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#A63A14]">
              De Nuestra Brasa y Barra
            </p>
            <h2 className="font-display mt-1 text-3xl font-bold text-[#1C1612] sm:text-4xl">
              Platos insignia de la casa
            </h2>
          </div>
          <Link
            href="/m/mesa-01-salon"
            className="text-xs font-bold text-[#A63A14] underline underline-offset-4 hover:text-[#7C2D12]"
          >
            Ver los 14 platos completos →
          </Link>
        </div>

        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {SIGNATURE_DISHES.map((dish) => (
            <article
              key={dish.name}
              className="group overflow-hidden rounded-3xl border border-[#E8DFD3] bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md"
            >
              <div className="relative h-52 w-full overflow-hidden bg-[#EFE8DE]">
                <img
                  src={dish.img}
                  alt={dish.name}
                  className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                />
                <span className="absolute top-3 left-3 rounded-full bg-[#1C1612]/80 px-3 py-1 text-[11px] font-semibold text-[#FAF6F0] backdrop-blur">
                  {dish.tag}
                </span>
              </div>
              <div className="p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="font-display text-xl font-bold text-[#1C1612]">{dish.name}</h3>
                  <span className="font-mono text-sm font-bold text-[#A63A14]">{dish.price}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#6B5E53]">{dish.desc}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Acceso Único al Panel del Equipo */}
      <footer className="border-t border-[#E5DDD2] bg-[#F2EBE1] py-10">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5">
          <div>
            <h3 className="font-display text-2xl font-bold text-[#1C1612]">
              Panel Único de Equipo (Recepción, Cocina y Meseros)
            </h3>
            <p className="mt-1 text-xs text-[#6B5E53]">
              Un solo acceso unificado: <code>fran@recepcion.com</code> ·{' '}
              <code>fran@cocina.com</code> · <code>fran@mesero.com</code> (Contraseña:{' '}
              <strong>1234</strong>)
            </p>
          </div>
          <Link
            href="/staff"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#1C1612] px-6 py-3 text-xs font-bold text-white shadow hover:bg-[#A63A14]"
          >
            <ShieldCheck className="h-4 w-4 text-[#FCD34D]" />
            Ingresar al Panel del Equipo →
          </Link>
        </div>
      </footer>
    </div>
  );
}
