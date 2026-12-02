import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const franPasswordHash = await bcrypt.hash('1234', 10);
  const adminPasswordHash = await bcrypt.hash('Gastro2026!', 10);
  const pinAdmin = await bcrypt.hash('1111', 8);
  const pinReception = await bcrypt.hash('2222', 8);
  const pinKds = await bcrypt.hash('3333', 8);
  const pinWaiter = await bcrypt.hash('4444', 8);

  const restaurant = await prisma.restaurant.upsert({
    where: { id: 'rest_brasa_dorada' },
    update: {},
    create: {
      id: 'rest_brasa_dorada',
      name: 'La Brasa Dorada',
      nit: '901456789-3',
      taxRegime: 'IMPOCONSUMO',
      defaultTaxIncluded: true,
      cashRoundingStep: 50,
      dianProvider: 'SANDBOX',
    },
  });

  const branch = await prisma.branch.upsert({
    where: { id: 'branch_zona_g' },
    update: { requireSessionPin: true },
    create: {
      id: 'branch_zona_g',
      restaurantId: restaurant.id,
      name: 'Sede Zona G — Bogotá',
      address: 'Calle 69A # 5-42, Bogotá D.C.',
      phone: '+57 310 555 0199',
      city: 'Bogotá',
      requireSessionPin: true,
      reservationWindowMin: 60,
      reservationGraceMin: 15,
    },
  });

  // Usuarios operativos unificados (fran@mesero.com, fran@recepcion.com, fran@cocina.com con clave 1234)
  const usersToUpsert = [
    {
      id: 'usr_fran_reception',
      name: 'Fran Recepción (Admin)',
      email: 'fran@recepcion.com',
      role: 'RECEPTION',
      passwordHash: franPasswordHash,
      quickPinHash: pinReception,
    },
    {
      id: 'usr_fran_kds',
      name: 'Fran Cocina',
      email: 'fran@cocina.com',
      role: 'KDS',
      passwordHash: franPasswordHash,
      quickPinHash: pinKds,
    },
    {
      id: 'usr_fran_waiter',
      name: 'Fran Mesero',
      email: 'fran@mesero.com',
      role: 'WAITER',
      passwordHash: franPasswordHash,
      quickPinHash: pinWaiter,
    },
    {
      id: 'usr_admin',
      name: 'Camila Gerente',
      email: 'admin@labrasadorada.co',
      role: 'ADMIN',
      passwordHash: adminPasswordHash,
      quickPinHash: pinAdmin,
    },
  ];

  for (const u of usersToUpsert) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: {
        name: u.name,
        role: u.role,
        passwordHash: u.passwordHash,
        quickPinHash: u.quickPinHash,
        active: true,
      },
      create: {
        ...u,
        restaurantId: restaurant.id,
        branchId: branch.id,
      },
    });
  }

  const tableConfigs = [
    { id: 'tbl_01', codeToken: 'mesa-01-salon', number: 'M1', zone: 'Salón', shape: 'SQUARE', capacity: 4, posX: -4, posY: -3, rotationY: 0, status: 'OCCUPIED' },
    { id: 'tbl_02', codeToken: 'mesa-02-salon', number: 'M2', zone: 'Salón', shape: 'SQUARE', capacity: 4, posX: 0, posY: -3, rotationY: 0, status: 'AVAILABLE' },
    { id: 'tbl_03', codeToken: 'mesa-03-salon', number: 'M3', zone: 'Salón', shape: 'ROUND', capacity: 2, posX: 4, posY: -3, rotationY: 0, status: 'AVAILABLE' },
    { id: 'tbl_04', codeToken: 'mesa-04-salon', number: 'M4', zone: 'Salón', shape: 'RECT', capacity: 6, posX: -4, posY: 1, rotationY: 0, status: 'RESERVED' },
    { id: 'tbl_05', codeToken: 'mesa-05-salon', number: 'M5', zone: 'Salón', shape: 'RECT', capacity: 6, posX: 0, posY: 1, rotationY: 0, status: 'AVAILABLE' },
    { id: 'tbl_06', codeToken: 'mesa-06-salon', number: 'M6', zone: 'Salón', shape: 'ROUND', capacity: 4, posX: 4, posY: 1, rotationY: 0, status: 'CLEANING' },
    { id: 'tbl_07', codeToken: 'mesa-07-terraza', number: 'T1', zone: 'Terraza', shape: 'ROUND', capacity: 2, posX: -4, posY: 5.5, rotationY: 15, status: 'AVAILABLE' },
    { id: 'tbl_08', codeToken: 'mesa-08-terraza', number: 'T2', zone: 'Terraza', shape: 'SQUARE', capacity: 4, posX: 0, posY: 5.5, rotationY: 0, status: 'AVAILABLE' },
    { id: 'tbl_09', codeToken: 'mesa-09-terraza', number: 'T3', zone: 'Terraza', shape: 'RECT', capacity: 8, posX: 4, posY: 5.5, rotationY: 0, status: 'PAYMENT_PENDING' },
    { id: 'tbl_10', codeToken: 'mesa-10-barra', number: 'B1', zone: 'Barra', shape: 'ROUND', capacity: 2, posX: -7, posY: -1, rotationY: 0, status: 'AVAILABLE' },
  ];

  for (const t of tableConfigs) {
    await prisma.table.upsert({
      where: { id: t.id },
      update: {},
      create: {
        ...t,
        restaurantId: restaurant.id,
        branchId: branch.id,
      },
    });
  }

  const categories = [
    { id: 'cat_entradas', name: 'Entradas y Para Compartir', sortOrder: 1, defaultStation: 'COCINA_FRIA' },
    { id: 'cat_fuertes', name: 'Cortes y Parrilla al Carbón', sortOrder: 2, defaultStation: 'COCINA_CALIENTE' },
    { id: 'cat_tipicos', name: 'Cocina Tradicional Colombiana', sortOrder: 3, defaultStation: 'COCINA_CALIENTE' },
    { id: 'cat_bebidas', name: 'Bebidas y Coctelería de Autor', sortOrder: 4, defaultStation: 'BARRA' },
    { id: 'cat_postres', name: 'Postres Artesanales', sortOrder: 5, defaultStation: 'POSTRES' },
  ];

  for (const c of categories) {
    await prisma.menuCategory.upsert({
      where: { id: c.id },
      update: { name: c.name, sortOrder: c.sortOrder, defaultStation: c.defaultStation },
      create: { ...c, restaurantId: restaurant.id, branchId: branch.id },
    });
  }

  const meatModifiers = JSON.stringify([
    {
      name: 'Término de la carne',
      required: true,
      options: [
        { name: 'Azul / Sellado', extraPriceCop: 0 },
        { name: 'Medio', extraPriceCop: 0 },
        { name: 'Tres cuartos', extraPriceCop: 0 },
        { name: 'Bien asado', extraPriceCop: 0 },
      ],
    },
    {
      name: 'Adiciones',
      required: false,
      options: [
        { name: 'Queso paipa gratinado', extraPriceCop: 6500 },
        { name: 'Chimichurri de la casa extra', extraPriceCop: 3000 },
        { name: 'Papas rústicas con romero', extraPriceCop: 8000 },
      ],
    },
  ]);

  const itemsData = [
    {
      id: 'item_empanadas',
      categoryId: 'cat_entradas',
      name: 'Empanadas de Pipián y Carne (x4)',
      description: 'Crujientes empanadas artesanales de maíz añejo con ají de maní tradicional.',
      priceCop: 22000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_CALIENTE',
      prepTimeBaseMin: 10,
      allergensJson: JSON.stringify(['Gluten', 'Maní']),
      modifiersJson: '[]',
      imageUrl: '/images/empanadas.jpg',
      stockQuantity: 25,
    },
    {
      id: 'item_ceviche',
      categoryId: 'cat_entradas',
      name: 'Ceviche de Camarón Pacífico',
      description: 'Camarones frescos en leche de tigre de maracuyá, cebolla morada y chips de plátano.',
      priceCop: 34000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_FRIA',
      prepTimeBaseMin: 8,
      allergensJson: JSON.stringify(['Mariscos']),
      modifiersJson: '[]',
      imageUrl: '/images/ceviche-pacifico.jpg',
      stockQuantity: 15,
    },
    {
      id: 'item_chicharron',
      categoryId: 'cat_entradas',
      name: 'Chicharrón Carnudo en Miel de Panela',
      description: 'Panceta crocante glaseada en reducción de panela, yuca frita dorada y limón.',
      priceCop: 31000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_CALIENTE',
      prepTimeBaseMin: 14,
      allergensJson: JSON.stringify([]),
      modifiersJson: '[]',
      imageUrl: '/images/chicharron.jpg',
      stockQuantity: 18,
    },
    {
      id: 'item_patacones',
      categoryId: 'cat_entradas',
      name: 'Patacones con Hogao y Guacamole',
      description: 'Plátano verde crocante con hogao bogotano a fuego lento y guacamole fresco.',
      priceCop: 24000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_FRIA',
      prepTimeBaseMin: 9,
      allergensJson: JSON.stringify([]),
      modifiersJson: '[]',
      imageUrl: '/images/patacones.jpg',
      stockQuantity: 22,
    },
    {
      id: 'item_lomo_trapo',
      categoryId: 'cat_fuertes',
      name: 'Lomo al Trapo 320g',
      description: 'Lomo fino envuelto en sal marina y orégano sobre brasas de carbón con papa criolla.',
      priceCop: 68000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_CALIENTE',
      prepTimeBaseMin: 20,
      allergensJson: JSON.stringify([]),
      modifiersJson: meatModifiers,
      imageUrl: '/images/lomo-trapo.jpg',
      stockQuantity: 12,
    },
    {
      id: 'item_costillas',
      categoryId: 'cat_fuertes',
      name: 'Costillas de Cerdo en Guayaba BBQ',
      description: 'Ahumadas 6 horas y glaseadas en salsa artesanal de guayaba y tamarindo con ensalada.',
      priceCop: 56000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_CALIENTE',
      prepTimeBaseMin: 18,
      allergensJson: JSON.stringify(['Sésamo']),
      modifiersJson: '[]',
      imageUrl: '/images/costillas.jpg',
      stockQuantity: 14,
    },
    {
      id: 'item_salmon',
      categoryId: 'cat_fuertes',
      name: 'Salmón a la Parrilla en Mantequilla de Hierbas',
      description: 'Filete sellado con espárragos asados, limón brûlée y puré cremoso de arracacha.',
      priceCop: 59000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_CALIENTE',
      prepTimeBaseMin: 16,
      allergensJson: JSON.stringify(['Pescado', 'Lácteos']),
      modifiersJson: '[]',
      imageUrl: '/images/salmon.jpg',
      stockQuantity: 10,
    },
    {
      id: 'item_ajiaco',
      categoryId: 'cat_tipicos',
      name: 'Ajiaco Santafereño Tradicional',
      description: 'Tres papas andinas, pollo desmechado, mazorca tierna, guascas, crema y aguacate.',
      priceCop: 42000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_CALIENTE',
      prepTimeBaseMin: 12,
      allergensJson: JSON.stringify(['Lácteos']),
      modifiersJson: '[]',
      imageUrl: '/images/ajiaco.jpg',
      stockQuantity: 20,
    },
    {
      id: 'item_picada_brasa',
      categoryId: 'cat_tipicos',
      name: 'Tabla Compartida de Empanadas y Chicharrón',
      description: 'Mix ideal para 3-4 personas con empanadas de pipián, panceta crocante y ají de maní.',
      priceCop: 48000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'COCINA_CALIENTE',
      prepTimeBaseMin: 15,
      allergensJson: JSON.stringify(['Maní', 'Gluten']),
      modifiersJson: '[]',
      imageUrl: '/images/entradas.jpg',
      stockQuantity: 16,
    },
    {
      id: 'item_limonada_coco',
      categoryId: 'cat_bebidas',
      name: 'Limonada de Coco Cremosa',
      description: 'Preparada al instante con leche de coco natural, coco tostado y limón tahití.',
      priceCop: 14500,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'BARRA',
      prepTimeBaseMin: 5,
      allergensJson: JSON.stringify([]),
      modifiersJson: '[]',
      imageUrl: '/images/limonada-coco.jpg',
      stockQuantity: null,
    },
    {
      id: 'item_mojito_lulo',
      categoryId: 'cat_bebidas',
      name: 'Mojito de Lulo y Hierbabuena',
      description: 'Ron añejo colombiano, pulpa fresca de lulo, hierbabuena macerada y soda.',
      priceCop: 29000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'BARRA',
      prepTimeBaseMin: 6,
      allergensJson: JSON.stringify([]),
      modifiersJson: '[]',
      imageUrl: '/images/mojito-lulo.jpg',
      stockQuantity: null,
    },
    {
      id: 'item_duo_barra',
      categoryId: 'cat_bebidas',
      name: 'Dúo Signature de Barra (x2)',
      description: 'Pareja de limonada de coco + mojito de lulo para compartir en mesa.',
      priceCop: 39000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'BARRA',
      prepTimeBaseMin: 7,
      allergensJson: JSON.stringify([]),
      modifiersJson: '[]',
      imageUrl: '/images/bebidas.jpg',
      stockQuantity: null,
    },
    {
      id: 'item_tiramisu_cafe',
      categoryId: 'cat_postres',
      name: 'Tiramisú de Café del Huila',
      description: 'Bizcochuelo en espresso colombiano, crema de mascarpone y cacao oscuro artesanal.',
      priceCop: 21000,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'POSTRES',
      prepTimeBaseMin: 5,
      allergensJson: JSON.stringify(['Lácteos', 'Huevo', 'Gluten']),
      modifiersJson: '[]',
      imageUrl: '/images/tiramisu.jpg',
      stockQuantity: 14,
    },
    {
      id: 'item_postre_natas',
      categoryId: 'cat_postres',
      name: 'Postre de Natas Tradicional',
      description: 'Receta clásica bogotana con canela en astilla y textura cremosa caramelizada.',
      priceCop: 18500,
      taxType: 'IMPOCONSUMO_8',
      taxIncluded: true,
      station: 'POSTRES',
      prepTimeBaseMin: 4,
      allergensJson: JSON.stringify(['Lácteos']),
      modifiersJson: '[]',
      imageUrl: '/images/postre-natas.jpg',
      stockQuantity: 12,
    },
  ];

  // Desactivar viejos ítems sin foto dedicada (como cerveza/agua si existían) para que no repitan imágenes
  await prisma.menuItem.updateMany({
    where: { id: { in: ['item_cerveza', 'item_agua'] } },
    data: { active: false, isAvailable: false },
  });

  for (const item of itemsData) {
    await prisma.menuItem.upsert({
      where: { id: item.id },
      update: {
        categoryId: item.categoryId,
        name: item.name,
        description: item.description,
        priceCop: item.priceCop,
        imageUrl: item.imageUrl,
        active: true,
      },
      create: {
        ...item,
        restaurantId: restaurant.id,
        branchId: branch.id,
      },
    });
  }

  await prisma.discountRule.upsert({
    where: { id: 'disc_bienvenido' },
    update: {},
    create: {
      id: 'disc_bienvenido',
      restaurantId: restaurant.id,
      branchId: branch.id,
      name: 'Cupón Bienvenida 10%',
      code: 'BIENVENIDO10',
      type: 'PERCENT',
      value: 10,
      maxDiscountCop: 30000,
      isHappyHour: false,
      daysOfWeekJson: '[]',
      maxUses: 500,
    },
  });

  await prisma.discountRule.upsert({
    where: { id: 'disc_happy_hour' },
    update: {},
    create: {
      id: 'disc_happy_hour',
      restaurantId: restaurant.id,
      branchId: branch.id,
      name: 'Happy Hour Tarde 15%',
      code: null,
      type: 'PERCENT',
      value: 15,
      maxDiscountCop: 25000,
      isHappyHour: true,
      daysOfWeekJson: JSON.stringify([3, 4, 5]),
      startTime: '16:00',
      endTime: '19:00',
    },
  });

  // Asegurar sesión activa de demostración en Mesa M1 protegida por PIN (1234)
  const existingM1 = await prisma.tableSession.findUnique({ where: { id: 'sess_demo_m1' } });
  if (!existingM1) {
    const activeSession = await prisma.tableSession.create({
      data: {
        id: 'sess_demo_m1',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableId: 'tbl_01',
        sessionLabel: 'Principal',
        visitPin: '1234',
        requirePinApproval: true,
        pinApproved: true,
        status: 'OPEN',
        openedByUserId: 'usr_fran_reception',
        subtotalBaseCop: 89815,
        impoconsumoCop: 7185,
        totalCop: 97000,
        balanceCop: 97000,
      },
    });

    const round1 = await prisma.orderRound.create({
      data: {
        id: 'round_demo_1',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableSessionId: activeSession.id,
        roundNumber: 1,
        idempotencyKey: 'seed-round-m1-1',
      },
    });

    await prisma.orderItem.createMany({
      data: [
        {
          id: 'oi_demo_1',
          orderRoundId: round1.id,
          tableSessionId: activeSession.id,
          menuItemId: 'item_lomo_trapo',
          itemName: 'Lomo al Trapo 320g',
          participantAlias: 'Mesa M1',
          station: 'COCINA_CALIENTE',
          quantity: 1,
          unitPriceCop: 68000,
          modifiersTotalCop: 0,
          modifiersJson: JSON.stringify([
            { groupName: 'Término de la carne', optionName: 'Medio', extraPriceCop: 0 },
          ]),
          notes: 'Sin sal extra',
          taxType: 'IMPOCONSUMO_8',
          taxIncluded: true,
          status: 'PREPARING',
        },
        {
          id: 'oi_demo_2',
          orderRoundId: round1.id,
          tableSessionId: activeSession.id,
          menuItemId: 'item_mojito_lulo',
          itemName: 'Mojito de Lulo y Hierbabuena',
          participantAlias: 'Mesa M1',
          station: 'BARRA',
          quantity: 1,
          unitPriceCop: 29000,
          modifiersTotalCop: 0,
          modifiersJson: '[]',
          taxType: 'IMPOCONSUMO_8',
          taxIncluded: true,
          status: 'READY',
          readyAt: new Date(),
        },
      ],
    });
  }

  await prisma.tableSession.updateMany({
    where: { branchId: branch.id, status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
    data: { requirePinApproval: true },
  });

  // Reserva activa para Mesa M4 (tbl_04) para que sea coherente con su estado RESERVED
  const existingResM4 = await prisma.reservation.findUnique({ where: { id: 'res_demo_m4' } });
  if (!existingResM4) {
    const reservedFor = new Date(Date.now() + 30 * 60 * 1000);
    const expiresAt = new Date(reservedFor.getTime() + 15 * 60 * 1000);
    await prisma.reservation.create({
      data: {
        id: 'res_demo_m4',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableId: 'tbl_04',
        customerName: 'Valentina Restrepo',
        customerPhone: '+57 311 456 7890',
        partySize: 4,
        reservedFor,
        expiresAt,
        status: 'CONFIRMED',
        notes: 'Mesa cerca de ventana (demo)',
      },
    });
  }

  // Sesión pendiente de pago en Terraza T3 (tbl_09) coherente con su estado PAYMENT_PENDING
  const existingT3 = await prisma.tableSession.findUnique({ where: { id: 'sess_demo_t3' } });
  if (!existingT3) {
    await prisma.tableSession.create({
      data: {
        id: 'sess_demo_t3',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableId: 'tbl_09',
        sessionLabel: 'Principal',
        visitPin: '5678',
        requirePinApproval: true,
        pinApproved: true,
        status: 'PAYMENT_PENDING',
        openedByUserId: 'usr_fran_reception',
        subtotalBaseCop: 65278,
        impoconsumoCop: 5222,
        totalCop: 70500,
        balanceCop: 70500,
      },
    });
    await prisma.orderRound.create({
      data: {
        id: 'round_demo_t3_1',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableSessionId: 'sess_demo_t3',
        roundNumber: 1,
        idempotencyKey: 'seed-round-t3-1',
      },
    });
    await prisma.orderItem.createMany({
      data: [
        {
          id: 'oi_demo_t3_1',
          orderRoundId: 'round_demo_t3_1',
          tableSessionId: 'sess_demo_t3',
          menuItemId: 'item_costillas',
          itemName: 'Costillas de Cerdo en Guayaba BBQ',
          participantAlias: 'Mesa T3',
          station: 'COCINA_CALIENTE',
          quantity: 1,
          unitPriceCop: 56000,
          modifiersTotalCop: 0,
          modifiersJson: '[]',
          taxType: 'IMPOCONSUMO_8',
          taxIncluded: true,
          status: 'DELIVERED',
          readyAt: new Date(Date.now() - 20 * 60 * 1000),
          deliveredAt: new Date(Date.now() - 15 * 60 * 1000),
        },
        {
          id: 'oi_demo_t3_2',
          orderRoundId: 'round_demo_t3_1',
          tableSessionId: 'sess_demo_t3',
          menuItemId: 'item_limonada_coco',
          itemName: 'Limonada de Coco Cremosa',
          participantAlias: 'Mesa T3',
          station: 'BARRA',
          quantity: 1,
          unitPriceCop: 14500,
          modifiersTotalCop: 0,
          modifiersJson: '[]',
          taxType: 'IMPOCONSUMO_8',
          taxIncluded: true,
          status: 'DELIVERED',
          readyAt: new Date(Date.now() - 25 * 60 * 1000),
          deliveredAt: new Date(Date.now() - 22 * 60 * 1000),
        },
      ],
    });
    await prisma.paymentTransaction.create({
      data: {
        id: 'pay_demo_t3_cash',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableSessionId: 'sess_demo_t3',
        method: 'CASH',
        splitMode: 'FULL',
        amountCop: 70500,
        tipCop: 6528,
        status: 'INITIATED',
        idempotencyKey: 'seed-pay-t3-cash',
        providerReference: 'CASH-SEED-T3',
      },
    });
  }

  // Sesión histórica cerrada en M5 para alimentar KPIs iniciales y analítica
  const existingHist = await prisma.tableSession.findUnique({ where: { id: 'sess_demo_hist_m5' } });
  if (!existingHist) {
    const openedAt = new Date(Date.now() - 3 * 3600 * 1000);
    const closedAt = new Date(Date.now() - 2 * 3600 * 1000);
    await prisma.tableSession.create({
      data: {
        id: 'sess_demo_hist_m5',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableId: 'tbl_05',
        sessionLabel: 'Principal',
        visitPin: '9012',
        requirePinApproval: true,
        pinApproved: true,
        status: 'CLOSED',
        openedByUserId: 'usr_fran_reception',
        openedAt,
        closedAt,
        subtotalBaseCop: 62963,
        impoconsumoCop: 5037,
        tipCop: 6296,
        totalCop: 68000,
        paidCop: 68000,
        balanceCop: 0,
      },
    });
    await prisma.orderRound.create({
      data: {
        id: 'round_demo_hist_1',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableSessionId: 'sess_demo_hist_m5',
        roundNumber: 1,
        idempotencyKey: 'seed-round-hist-1',
        createdAt: openedAt,
      },
    });
    await prisma.orderItem.create({
      data: {
        id: 'oi_demo_hist_1',
        orderRoundId: 'round_demo_hist_1',
        tableSessionId: 'sess_demo_hist_m5',
        menuItemId: 'item_lomo_trapo',
        itemName: 'Lomo al Trapo 320g',
        participantAlias: 'Mesa M5',
        station: 'COCINA_CALIENTE',
        quantity: 1,
        unitPriceCop: 68000,
        modifiersTotalCop: 0,
        modifiersJson: '[]',
        taxType: 'IMPOCONSUMO_8',
        taxIncluded: true,
        status: 'DELIVERED',
        createdAt: openedAt,
        readyAt: new Date(openedAt.getTime() + 14 * 60 * 1000),
        deliveredAt: new Date(openedAt.getTime() + 16 * 60 * 1000),
      },
    });
    await prisma.paymentTransaction.create({
      data: {
        id: 'pay_demo_hist_1',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableSessionId: 'sess_demo_hist_m5',
        method: 'WOMPI_CARD',
        splitMode: 'FULL',
        amountCop: 68000,
        tipCop: 6296,
        status: 'APPROVED',
        idempotencyKey: 'seed-pay-hist-1',
        providerReference: 'GASTRO-SEED-HIST',
      },
    });
    await prisma.electronicInvoice.create({
      data: {
        id: 'inv_demo_hist_1',
        restaurantId: restaurant.id,
        branchId: branch.id,
        tableSessionId: 'sess_demo_hist_m5',
        docType: 'ELECTRONIC_POS',
        customerDocType: 'CONSUMIDOR_FINAL',
        customerDocNumber: '222222222222',
        customerName: 'Consumidor Final',
        subtotalBaseCop: 62963,
        impoconsumoCop: 5037,
        tipCop: 6296,
        totalCop: 74296,
        provider: 'SANDBOX',
        dianStatus: 'ACCEPTED',
        invoiceNumber: 'POS-1001',
        cufeCude: 'CUDE-SANDBOX-SEED-DEMO-HIST-001',
        pdfUrl: '/api/billing/receipt/sess_demo_hist_m5',
      },
    });
  }

  console.log('Seed actualizado con éxito: 14 platos con fotos únicas + usuarios fran@*.com (1234)');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
