import { accountRequest } from './account-api.js';

const dictionary = {
  ru: {
    title: 'Ручная модерация', telegram: 'Импорт Telegram', reviewed: 'Отметить просмотренным', company: 'Компании', listing: 'Предложения поставщиков', request: 'Заявки покупателей',
    reason: 'Причина решения', approve: 'Одобрить', return: 'Вернуть на правку', reject: 'Отклонить',
    empty: 'Очередь пуста.', busy: 'Обновление очереди…', done: 'Решение сохранено.',
    conflict: 'Эта версия уже рассмотрена или изменилась.', unavailable: 'Не удалось загрузить очередь.',
    version: 'Версия', amount: 'Количество', price: 'Цена',
  },
  kk: {
    title: 'Қолмен модерациялау', telegram: 'Telegram импорты', reviewed: 'Қаралды деп белгілеу', company: 'Компаниялар', listing: 'Жеткізуші ұсыныстары', request: 'Сатып алушы өтінімдері',
    reason: 'Шешімнің себебі', approve: 'Мақұлдау', return: 'Түзетуге қайтару', reject: 'Қабылдамау',
    empty: 'Кезек бос.', busy: 'Кезек жаңартылуда…', done: 'Шешім сақталды.',
    conflict: 'Бұл нұсқа қаралды немесе өзгертілді.', unavailable: 'Кезекті жүктеу мүмкін болмады.',
    version: 'Нұсқа', amount: 'Саны', price: 'Бағасы',
  },
};
const types = ['company', 'listing', 'request', 'telegram'];

function append(parent, tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  parent.append(element);
  return element;
}

export function renderModeration(parent, lang) {
  const text = dictionary[lang] ?? dictionary.ru;
  const root = document.createElement('section');
  root.dataset.moderation = '';
  root.hidden = true;
  append(root, 'h2', text.title);
  const status = append(root, 'p', text.busy);
  status.setAttribute('role', 'status');
  const queue = document.createElement('div');
  root.append(queue);
  parent.append(root);

  function card(kind, review, container) {
    const record = document.createElement('article');
    record.className = 'panel';
    record.dataset.reviewKind = kind;
    const plant = lang === 'kk' ? review.plantNameKk : review.plantNameRu;
    const heading = kind === 'telegram' ? review.channelId + ' · ' + review.messageId : review.profile?.legalName ?? review.title ??
      ([plant, review.cultivar].filter(Boolean).join(' · ') || review.variantId);
    append(record, 'h4', heading);
    if (kind === 'telegram') {
      append(record, 'p', review.body);
    } else if (kind === 'company') {
      append(record, 'p', [review.profile.bin, review.profile.regionCode].join(' · '));
    } else {
      append(record, 'p', [text.version + ' ' + review.version, review.regionCode].join(' · '));
      if (kind === 'listing') append(record, 'p', [review.companyName,
        text.amount + ' ' + review.quantity + ' ' + review.unitCode, text.price + ' ' + review.priceKzt + ' ₸'].join(' · '));
      if (kind === 'request') {
        for (const item of review.items) append(record, 'p',
          [item.description ?? String(item.line), item.quantity + ' ' + item.unitCode].join(' · '));
      }
    }
    const form = document.createElement('form');
    const controls = kind === 'telegram' ? `<button type="submit" value="reviewed">${text.reviewed}</button>`
      : `<button type="submit" value="approved">${text.approve}</button>
        <button type="submit" value="returned">${text.return}</button>
        <button type="submit" value="rejected">${text.reject}</button>`;
    form.innerHTML = `<label>${text.reason}<textarea name="reason" required maxlength="500"></textarea></label>
      <div class="btns">${controls}</div>`;
    let pending = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const decision = event.submitter?.value;
      const reason = form.elements.reason.value.trim();
      if (pending || !decision || !reason) return;
      pending = true;
      for (const button of form.querySelectorAll('button')) button.disabled = true;
      try {
        const payload = kind === 'telegram' ? { note: reason } :
          { decision, reason, ...(kind !== 'company' && { version: review.version }) };
        await accountRequest('/admin/' + kind + '-reviews/' + review.id + '/decision', payload);
        await refresh();
        status.textContent = text.done;
      } catch (error) {
        if (error.status === 403 || error.status === 401) root.hidden = true;
        else if (error.status === 409) {
          await refresh().catch(() => {});
          status.textContent = text.conflict;
        } else status.textContent = text.unavailable;
      } finally {
        pending = false;
        for (const button of form.querySelectorAll('button')) button.disabled = false;
      }
    });
    record.append(form);
    container.append(record);
  }

  async function refresh() {
    const company = await accountRequest('/admin/company-reviews');
    const [listing, request, telegram] = await Promise.all([
      accountRequest('/admin/listing-reviews'), accountRequest('/admin/request-reviews'), accountRequest('/admin/telegram-reviews'),
    ]);
    if (!root.isConnected) return;
    const responses = { company, listing, request, telegram };
    queue.replaceChildren();
    for (const kind of types) {
      const group = document.createElement('section');
      append(group, 'h3', text[kind]);
      for (const entry of responses[kind].items) card(kind, entry, group);
      if (!responses[kind].items.length) append(group, 'p', text.empty);
      queue.append(group);
    }
    status.textContent = '';
    root.hidden = false;
  }

  refresh().catch(error => {
    if (error.status !== 403 && error.status !== 401) status.textContent = text.unavailable;
  });
}
