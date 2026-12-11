import { accountRequest } from './account-api.js';
import { createChatPanel } from './chat-api.js';
import { catalogPlants, dateInput } from './listing-api.js';

const vocabulary = {
  ru: {
    requests: 'Заявки покупателя', quotes: 'Коммерческие предложения', title: 'Название заявки', region: 'Регион доставки',
    due: 'Срок поставки', partial: 'Принимать частичные предложения', add: 'Добавить строку', remove: 'Удалить строку',
    description: 'Описание растения', plant: 'Растение из каталога', manual: 'Свободное описание', variant: 'Вариант',
    unit: 'Единица измерения', quantity: 'Количество', request: 'Заявка', select: 'Выберите заявку',
    create: 'Создать заявку', submit: 'Отправить заявку на проверку', close: 'Закрыть заявку', inbox: 'Полученные КП',
    price: 'Цена за единицу, ₸', delivery: 'Доставка, ₸', deliveryBy: 'Доставим до', note: 'Условия',
    send: 'Отправить КП', withdraw: 'Отозвать КП', total: 'Итого', withdrawn: 'Отозвано',
    empty: 'Записей пока нет.', success: 'Данные сохранены.', needVerified: 'Для торговли подтвердите компанию.',
    failure: 'Проверьте данные и актуальность версии. Действие могло потребовать обновления списка.',
    states: { draft: 'Черновик', pending: 'На проверке', approved: 'Опубликовано', returned: 'Вернули на правку',
      rejected: 'Отклонено', closed: 'Закрыта' },
  },
  kk: {
    requests: 'Сатып алушы өтінімдері', quotes: 'Коммерциялық ұсыныстар', title: 'Өтінім атауы', region: 'Жеткізу өңірі',
    due: 'Жеткізу мерзімі', partial: 'Ішінара ұсыныстарды қабылдау', add: 'Жол қосу', remove: 'Жолды жою',
    description: 'Өсімдік сипаттамасы', plant: 'Каталогтағы өсімдік', manual: 'Еркін сипаттама', variant: 'Нұсқа',
    unit: 'Өлшем бірлігі', quantity: 'Саны', request: 'Өтінім', select: 'Өтінімді таңдаңыз',
    create: 'Өтінім құру', submit: 'Өтінімді тексеруге жіберу', close: 'Өтінімді жабу', inbox: 'Алынған ұсыныстар',
    price: 'Бірлік бағасы, ₸', delivery: 'Жеткізу, ₸', deliveryBy: 'Жеткізу күні', note: 'Шарттар',
    send: 'Ұсыныс жіберу', withdraw: 'Ұсынысты қайтарып алу', total: 'Барлығы', withdrawn: 'Қайтарылды',
    empty: 'Жазбалар әлі жоқ.', success: 'Деректер сақталды.', needVerified: 'Сауда жасау үшін компанияны растаңыз.',
    failure: 'Деректер мен нұсқаны тексеріңіз. Тізімді жаңарту қажет болуы мүмкін.',
    states: { draft: 'Жоба', pending: 'Тексеруде', approved: 'Жарияланды', returned: 'Түзетуге қайтарылды',
      rejected: 'Қабылданбады', closed: 'Жабылды' },
  },
};

async function collection(path, query = '') {
  const items = [];
  let cursor;
  do {
    const page = await accountRequest(path + '?' + query + (cursor ? (query ? '&' : '') + 'cursor=' + encodeURIComponent(cursor) : ''));
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

function addText(parent, name, value) {
  const element = document.createElement(name);
  element.textContent = value;
  parent.append(element);
  return element;
}

function button(parent, label, status, failure, run) {
  const control = addText(parent, 'button', label);
  control.type = 'button';
  control.onclick = async () => {
    control.disabled = true;
    try { await run(); }
    catch { status.textContent = failure; }
    finally { control.disabled = false; }
  };
  return control;
}

const decimal = value => value.trim().replace(',', '.');

function until(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid delivery time');
  return date.toISOString();
}

function quoteSummary(container, quotes, text, canWithdraw, chat) {
  container.replaceChildren();
  if (!quotes.length) addText(container, 'p', text.empty);
  for (const quote of quotes) {
    const row = document.createElement('article');
    row.className = 'panel';
    row.dataset.commercialQuote = '';
    addText(row, 'strong', text.total + ' · ' + quote.totalKzt + ' ₸');
    addText(row, 'p', text.delivery + ' ' + quote.deliveryKzt + ' · ' +
      new Date(quote.deliveryBy).toLocaleDateString());
    for (const item of quote.items) addText(row, 'p', item.line + ' · ' + item.quantity + ' × ' + item.priceKzt + ' ₸');
    if (quote.note) addText(row, 'p', quote.note);
    chat?.attach(row, quote.id);
    if (quote.withdrawnAt) addText(row, 'p', text.withdrawn);
    else if (canWithdraw) canWithdraw(row, quote);
    container.append(row);
  }
}

function renderBuyer(root, company, regions, lang, text, chat) {
  const base = '/companies/' + company.id + '/requests';
  root.insertAdjacentHTML('beforeend', `<h4>${text.requests}</h4>
    <form data-buyer-request>
      <label>${text.title}<input name="title" required maxlength="120"></label>
      <label>${text.region}<select name="regionCode" required></select></label>
      <label>${text.due}<input name="requiredBy" type="datetime-local" required></label>
      <label><input name="allowPartial" type="checkbox">${text.partial}</label>
      <div data-request-lines></div>
      <div class="btns"><button type="button" data-request-add disabled>${text.add}</button>
        <button type="submit" class="primary" disabled>${text.create}</button></div>
    </form><p class="hint" role="status" data-request-feedback></p><div data-request-list></div>`);
  const form = root.querySelector('[data-buyer-request]');
  const lines = form.querySelector('[data-request-lines]');
  const feedback = root.querySelector('[data-request-feedback]');
  const list = root.querySelector('[data-request-list]');
  const create = form.querySelector('[type=submit]');
  const add = form.querySelector('[data-request-add]');
  const translate = item => lang === 'kk' ? item.nameKk : item.nameRu;
  const plantsById = new Map();
  let units;
  let plants;
  let loading = false;

  function row() {
    if (lines.children.length >= 40) return;
    const item = document.createElement('fieldset');
    item.dataset.requestLine = '';
    item.innerHTML = `
      <label>${text.plant}<select name="plant"></select></label>
      <label>${text.variant}<select name="variantId" disabled></select></label>
      <label>${text.description}<input name="description" required maxlength="160"></label>
      <label>${text.quantity}<input name="quantity" required inputmode="decimal"></label>
      <label>${text.unit}<select name="unitCode" required></select></label>
      <button type="button">${text.remove}</button>`;
    const plant = item.querySelector('[name=plant]');
    const variant = item.querySelector('[name=variantId]');
    const description = item.querySelector('[name=description]');
    const unit = item.querySelector('[name=unitCode]');
    plant.replaceChildren(new Option(text.manual, ''), ...plants.map(entry => new Option(translate(entry), entry.id)));
    unit.replaceChildren(...units.map(entry => new Option(translate(entry), entry.code)));
    plant.onchange = async () => {
      const id = plant.value;
      description.disabled = Boolean(id);
      variant.disabled = true;
      variant.replaceChildren();
      unit.disabled = Boolean(id);
      if (!id) return;
      try {
        if (!plantsById.has(id)) {
          const result = await accountRequest('/plants/' + id);
          plantsById.set(id, result.plant.variants);
        }
        if (id !== plant.value) return;
        const variants = plantsById.get(id);
        variant.replaceChildren(...variants.map(entry => new Option(entry.cultivar ?? entry.unitCode, entry.id)));
        variant.disabled = false;
        unit.value = variants[0]?.unitCode ?? '';
      } catch { feedback.textContent = text.failure; }
    };
    variant.onchange = () => {
      unit.value = plantsById.get(plant.value).find(entry => entry.id === variant.value)?.unitCode ?? '';
    };
    item.querySelector('button').onclick = () => { if (lines.children.length > 1) item.remove(); };
    lines.append(item);
  }

  async function refresh() {
    const { items } = await accountRequest(base);
    list.replaceChildren();
    if (!items.length) addText(list, 'p', text.empty);
    for (const entry of items) {
      const card = document.createElement('article');
      card.className = 'panel';
      card.dataset.buyerRequestEntry = '';
      addText(card, 'h5', entry.title);
      addText(card, 'p', text.states[entry.status] ?? entry.status);
      if (entry.status === 'draft') button(card, text.submit, feedback, text.failure, async () => {
        await accountRequest('/requests/' + entry.id + '/submit', { version: entry.version });
        await refresh();
      });
      if (entry.status !== 'closed') button(card, text.close, feedback, text.failure, async () => {
        await accountRequest('/requests/' + entry.id + '/close', { version: entry.version });
        await refresh();
      });
      const incoming = document.createElement('div');
      incoming.dataset.receivedQuotes = '';
      button(card, text.inbox, feedback, text.failure, async () => {
        quoteSummary(incoming, await collection(base + '/' + entry.id + '/quotes'), text, null, chat);
      });
      card.append(incoming);
      list.append(card);
    }
  }

  form.elements.regionCode.replaceChildren(...regions.map(entry => new Option(translate(entry), entry.code)));
  form.elements.regionCode.value = company.regionCode;
  form.elements.requiredBy.value = dateInput(Date.now() + 7 * 86400000);
  add.onclick = row;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (loading) return;
    loading = create.disabled = true;
    try {
      const items = [...lines.children].map(entry => {
        const value = key => entry.querySelector('[name=' + key + ']').value.trim();
        const variant = value('variantId');
        if (value('plant') && !variant) throw new Error('A variant must be selected');
        return { ...(variant ? { variantId: variant } : { description: value('description') }),
          quantity: decimal(value('quantity')), unitCode: value('unitCode') };
      });
      await accountRequest(base, { title: form.elements.title.value.trim(), regionCode: form.elements.regionCode.value,
        requiredBy: until(form.elements.requiredBy.value), allowPartial: form.elements.allowPartial.checked, items });
      form.elements.title.value = '';
      lines.replaceChildren();
      row();
      await refresh();
      feedback.textContent = text.success;
    } catch { feedback.textContent = text.failure; }
    finally { loading = create.disabled = false; }
  });

  Promise.all([catalogPlants(), collection('/reference/units', 'limit=100'), refresh()]).then(([entries, unitEntries]) => {
    plants = entries;
    units = unitEntries;
    row();
    add.disabled = create.disabled = false;
  }).catch(() => { feedback.textContent = text.failure; });
}

function renderSupplier(root, company, lang, text, chat) {
  const base = '/companies/' + company.id + '/quotes';
  root.insertAdjacentHTML('beforeend', `<h4>${text.quotes}</h4>
    <label>${text.request}<select data-request-for-quote></select></label>
    <div data-quote-compose></div><p class="hint" role="status" data-quote-feedback></p><div data-supplier-quotes></div>`);
  const selection = root.querySelector('[data-request-for-quote]');
  const compose = root.querySelector('[data-quote-compose]');
  const feedback = root.querySelector('[data-quote-feedback]');
  const sent = root.querySelector('[data-supplier-quotes]');
  let selectionRevision = 0;

  async function loadQuotes() {
    quoteSummary(sent, await collection(base), text, (container, quote) => button(container, text.withdraw, feedback, text.failure, async () => {
      await accountRequest(base + '/' + quote.id + '/withdraw', {});
      await loadQuotes();
    }), chat);
  }

  selection.onchange = async () => {
    const revision = ++selectionRevision;
    compose.replaceChildren();
    if (!selection.value) return;
    try {
      const { request } = await accountRequest('/requests/' + selection.value);
      if (revision !== selectionRevision) return;
      const form = document.createElement('form');
      form.dataset.quoteForm = '';
      form.innerHTML = `<div data-quote-lines></div>
        <label>${text.delivery}<input name="deliveryKzt" inputmode="decimal" value="0" required></label>
        <label>${text.deliveryBy}<input name="deliveryBy" type="datetime-local" required></label>
        <label>${text.note}<textarea name="note" maxlength="500"></textarea></label>
        <button type="submit" class="primary">${text.send}</button>`;
      const rows = form.querySelector('[data-quote-lines]');
      for (const line of request.items) {
        const field = document.createElement('fieldset');
        field.dataset.quoteLine = String(line.line);
        const plant = lang === 'kk' ? line.plantNameKk : line.plantNameRu;
        addText(field, 'legend', [line.description || plant || String(line.line), line.cultivar,
          line.quantity + ' ' + line.unitCode].filter(Boolean).join(' · '));
        field.insertAdjacentHTML('beforeend', `<label>${text.quantity}<input name="quantity" inputmode="decimal"></label>
          <label>${text.price}<input name="priceKzt" inputmode="decimal"></label>`);
        if (!request.allowPartial) field.querySelector('[name=quantity]').value = line.quantity;
        rows.append(field);
      }
      let fingerprint;
      let key;
      form.elements.deliveryBy.value = dateInput(Math.min(Date.parse(request.requiredBy) - 60000, Date.now() + 86400000));
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const submit = form.querySelector('[type=submit]');
        if (submit.disabled) return;
        submit.disabled = true;
        try {
          const lines = [...rows.children].map(item => ({
            line: Number(item.dataset.quoteLine), quantity: decimal(item.querySelector('[name=quantity]').value),
            priceKzt: decimal(item.querySelector('[name=priceKzt]').value),
          })).filter(item => item.quantity || item.priceKzt);
          const payload = { requestId: request.id, requestVersion: request.version, lines,
            deliveryKzt: decimal(form.elements.deliveryKzt.value), deliveryBy: until(form.elements.deliveryBy.value),
            note: form.elements.note.value.trim() };
          const current = JSON.stringify(payload);
          if (fingerprint !== current) { fingerprint = current; key = crypto.randomUUID(); }
          await accountRequest(base, { ...payload, idempotencyKey: key });
          if (form.isConnected) { selection.value = ''; compose.replaceChildren(); }
          await loadQuotes();
          feedback.textContent = text.success;
        } catch { feedback.textContent = text.failure; }
        finally { submit.disabled = false; }
      });
      compose.append(form);
    } catch { feedback.textContent = text.failure; }
  };

  Promise.all([collection('/requests'), loadQuotes()]).then(([items]) => {
    selection.replaceChildren(new Option(text.select, ''), ...items.filter(item => item.companyId !== company.id)
      .map(item => new Option(item.title, item.id)));
  }).catch(() => { feedback.textContent = text.failure; });
}

export function renderTrading(parent, company, regions, lang) {
  const buyer = company.buyer && ['owner', 'manager', 'buyer'].includes(company.role);
  const supplier = company.supplier && ['owner', 'manager', 'supplier'].includes(company.role);
  if (!buyer && !supplier) return;
  const text = vocabulary[lang] ?? vocabulary.ru;
  if (company.status !== 'verified') {
    if (buyer) addText(parent, 'p', text.needVerified);
    return;
  }
  const chat = createChatPanel(parent, company, lang);
  if (buyer) {
    const buyerPanel = document.createElement('section');
    parent.append(buyerPanel);
    renderBuyer(buyerPanel, company, regions, lang, text, chat);
  }
  if (supplier) {
    const supplierPanel = document.createElement('section');
    parent.append(supplierPanel);
    renderSupplier(supplierPanel, company, lang, text, chat);
  }
}
