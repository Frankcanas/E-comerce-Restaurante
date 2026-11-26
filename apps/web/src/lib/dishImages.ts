export function resolveDishImage(item: {
  id?: string;
  name?: string;
  station?: string;
  imageUrl?: string | null;
}): string {
  if (item.imageUrl && item.imageUrl.trim().length > 0) {
    return item.imageUrl;
  }

  const name = (item.name || '').toLowerCase();
  const id = (item.id || '').toLowerCase();

  if (id.includes('empanada') || name.includes('empanada')) return '/images/empanadas.jpg';
  if (id.includes('ceviche') || name.includes('ceviche')) return '/images/ceviche-pacifico.jpg';
  if (id.includes('chicharron') || name.includes('chicharrón')) return '/images/chicharron.jpg';
  if (id.includes('patacones') || name.includes('patacon')) return '/images/patacones.jpg';
  if (id.includes('lomo') || name.includes('lomo')) return '/images/lomo-trapo.jpg';
  if (id.includes('costilla') || name.includes('costilla')) return '/images/costillas.jpg';
  if (id.includes('salmon') || name.includes('salmón') || name.includes('salmon')) return '/images/salmon.jpg';
  if (id.includes('ajiaco') || name.includes('ajiaco')) return '/images/ajiaco.jpg';
  if (id.includes('picada') || name.includes('tabla')) return '/images/entradas.jpg';
  if (id.includes('limonada') || name.includes('limonada')) return '/images/limonada-coco.jpg';
  if (id.includes('mojito') || name.includes('mojito')) return '/images/mojito-lulo.jpg';
  if (id.includes('duo') || name.includes('dúo') || name.includes('coctel')) return '/images/bebidas.jpg';
  if (id.includes('tiramisu') || name.includes('tiramisú')) return '/images/tiramisu.jpg';
  if (id.includes('natas') || name.includes('natas')) return '/images/postre-natas.jpg';
  if (item.station === 'BARRA') return '/images/bebidas.jpg';
  if (item.station === 'POSTRES') return '/images/postres.jpg';
  if (item.station === 'COCINA_FRIA') return '/images/ceviche-pacifico.jpg';
  return '/images/lomo-trapo.jpg';
}
