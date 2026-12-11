const empty = { nurseries: [], people: {} };
const quantityFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });
const rootLabels = { bare_root: 'открытые корни', root_ball: 'корневой ком', container: 'контейнер' };

function groupEntries(entries) {
  const suppliers = new Map();
  const people = {};
  for (const entry of entries) {
    const supplierId = entry.companyId + '-' + entry.regionCode;
    if (!suppliers.has(supplierId)) {
      people[supplierId] = entry.companyName;
      suppliers.set(supplierId, { id: supplierId, city: entry.regionName, specialty: 'Оптовый ассортимент', stock: [] });
    }
    const height = entry.minHeightCm === null ? '' :
      (entry.minHeightCm === entry.maxHeightCm ? entry.minHeightCm : entry.minHeightCm + '–' + entry.maxHeightCm) + ' см';
    suppliers.get(supplierId).stock.push({
      id: entry.id,
      name: [entry.plantName, entry.cultivar].filter(Boolean).join(' '),
      spec: [height, rootLabels[entry.rootType]].filter(Boolean).join(' · '),
      group: entry.categoryName,
      categoryKey: entry.categoryCode.toLowerCase().replace(/^demo-/, ''),
      price: Number(entry.priceKzt),
      qty: Number(entry.quantity),
      quantityLabel: quantityFormat.format(entry.quantity),
      unit: entry.unitName,
      addedAt: Date.parse(entry.addedAt),
      searchable: [entry.botanicalName, entry.plantNameKk, ...entry.aliases].filter(Boolean).join(' '),
    });
  }
  return { nurseries: [...suppliers.values()], people };
}

export async function loadCatalogPreview() {
  const entries = [];
  const cursors = new Set();
  const signal = AbortSignal.timeout(7000);
  let cursor = null;
  do {
    const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : '';
    const response = await fetch('/api/v1/market/catalog' + query, { signal, credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new Error('Не удалось загрузить каталог.');
    const page = await response.json();
    if (!Array.isArray(page.items) || (page.nextCursor !== null && typeof page.nextCursor !== 'string') ||
        cursors.has(page.nextCursor) || cursors.size >= 40) throw new Error('Некорректный ответ каталога.');
    entries.push(...page.items);
    cursor = page.nextCursor;
    cursors.add(cursor);
  } while (cursor);
  return entries.length ? groupEntries(entries) : empty;
}
