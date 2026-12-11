import { accountRequest } from './account-api.js';

const textByLanguage = {
  ru: {
    title: 'Предложения поставщика', intro: 'Здесь можно сохранить предложение и отправить его на проверку.',
    plant: 'Растение', variant: 'Вариант', region: 'Регион поставки', quantity: 'Количество',
    price: 'Цена за единицу, ₸', expires: 'Наличие до', create: 'Создать предложение', save: 'Сохранить версию',
    submit: 'На модерацию', archive: 'Архивировать', edit: 'Редактировать', cancel: 'Отменить правки',
    unverified: 'Перед созданием предложений подтвердите компанию.', empty: 'Предложений пока нет.',
    invalid: 'Проверьте вариант, количество, цену и дату наличия.',
    stale: 'Предложение уже изменилось. Список обновлён.', fail: 'Предложения временно недоступны.',
    saved: 'Предложение сохранено.', sent: 'Предложение отправлено на модерацию.', archived: 'Предложение архивировано.',
    states: { draft: 'Черновик', pending: 'На проверке', approved: 'Опубликовано', returned: 'Вернули на правку',
      rejected: 'Отклонено', archived: 'В архиве' },
  },
  kk: {
    title: 'Жеткізуші ұсыныстары', intro: 'Ұсынысты сақтап, тексеруге жіберіңіз.',
    plant: 'Өсімдік', variant: 'Нұсқа', region: 'Жеткізу өңірі', quantity: 'Саны',
    price: 'Бірлік бағасы, ₸', expires: 'Қолжетімді күні', create: 'Ұсыныс құру', save: 'Нұсқаны сақтау',
    submit: 'Тексеруге жіберу', archive: 'Мұрағаттау', edit: 'Өңдеу', cancel: 'Өзгерістерді болдырмау',
    unverified: 'Ұсыныс жасау үшін компанияны растаңыз.', empty: 'Ұсыныстар әлі жоқ.',
    invalid: 'Нұсқаны, санын, бағасын және күнін тексеріңіз.',
    stale: 'Ұсыныс өзгерді. Тізім жаңартылды.', fail: 'Ұсыныстар уақытша қолжетімсіз.',
    saved: 'Ұсыныс сақталды.', sent: 'Ұсыныс тексеруге жіберілді.', archived: 'Ұсыныс мұрағатталды.',
    states: { draft: 'Жоба', pending: 'Тексеруде', approved: 'Жарияланды', returned: 'Түзетуге қайтарылды',
      rejected: 'Қабылданбады', archived: 'Мұрағатта' },
  },
};

export function dateInput(value) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export async function catalogPlants() {
  const plants = [];
  let cursor = null;
  do {
    const page = await accountRequest('/plants?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    plants.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return plants;
}

export function renderListings(parent, company, regions, lang) {
  if (!company.supplier || !['owner', 'manager', 'supplier'].includes(company.role)) return;
  const text = textByLanguage[lang] ?? textByLanguage.ru;
  const section = document.createElement('section');
  section.dataset.companyListings = '';
  const title = document.createElement('h4');
  title.textContent = text.title;
  section.append(title);
  parent.append(section);
  if (company.status !== 'verified') {
    const notice = document.createElement('p');
    notice.textContent = text.unverified;
    section.append(notice);
    return;
  }
  section.insertAdjacentHTML('beforeend', `
    <p>${text.intro}</p>
    <form data-listing-form>
      <fieldset disabled data-listing-fields>
      <label>${text.plant}<select name="plantId" required></select></label>
      <label>${text.variant}<select name="variantId" required></select></label>
      <label>${text.region}<select name="regionCode" required></select></label>
      <label>${text.quantity}<input name="quantity" inputmode="decimal" maxlength="19" required></label>
      <label>${text.price}<input name="priceKzt" inputmode="decimal" maxlength="16" required></label>
      <label>${text.expires}<input name="validUntil" type="datetime-local" required></label>
      <div class="btns"><button class="primary" type="submit" disabled>${text.create}</button>
        <button type="button" data-edit-cancel hidden>${text.cancel}</button></div>
      </fieldset>
    </form><p class="hint" role="status" data-listing-status></p><div data-listing-entries></div>`);
  const form = section.querySelector('form');
  const status = section.querySelector('[data-listing-status]');
  const entries = section.querySelector('[data-listing-entries]');
  const submit = form.querySelector('[type=submit]');
  const cancel = form.querySelector('[data-edit-cancel]');
  const collection = '/companies/' + company.id + '/listings';
  const variantNames = new Map();
  const variantPlants = new Map();
  let editing = null;
  let generation = 0;
  let saving = false;

  function resetForm() {
    form.reset();
    editing = null;
    form.elements.regionCode.value = company.regionCode;
    form.elements.validUntil.value = dateInput(Date.now() + 30 * 86400000);
    submit.textContent = text.create;
    cancel.hidden = true;
  }

  function showVariants() {
    const plantId = form.elements.plantId.value;
    form.elements.variantId.replaceChildren(...Array.from(variantPlants.get(plantId) ?? [], item =>
      new Option(variantNames.get(item.id), item.id)));
    submit.disabled = saving || form.elements.variantId.options.length === 0;
  }

  async function loadSelected() {
    const id = form.elements.plantId.value;
    if (id && !variantPlants.has(id)) {
      const { plant } = await accountRequest('/plants/' + id);
      variantPlants.set(id, plant.variants);
      for (const item of plant.variants) {
        variantNames.set(item.id, [lang === 'kk' ? plant.nameKk : plant.nameRu, item.cultivar, item.unitCode].filter(Boolean).join(' · '));
      }
    }
    showVariants();
  }

  async function edit(data) {
    if (!data.plantId) { status.textContent = text.invalid; return; }
    editing = data;
    form.elements.plantId.value = data.plantId;
    await loadSelected();
    form.elements.variantId.value = data.variantId;
    form.elements.regionCode.value = data.regionCode;
    form.elements.quantity.value = data.quantity;
    form.elements.priceKzt.value = data.priceKzt;
    form.elements.validUntil.value = dateInput(data.validUntil);
    submit.textContent = text.save;
    cancel.hidden = false;
    form.elements.quantity.focus();
  }

  function action(row, label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = async () => {
      button.disabled = true;
      try {
        await handler();
      } catch (error) {
        status.textContent = error.status === 409 ? text.stale : text.fail;
        if (error.status === 409) await reload().catch(() => {});
      } finally {
        button.disabled = false;
      }
    };
    row.append(button);
  }

  async function reload() {
    const mark = ++generation;
    const { items } = await accountRequest(collection);
    if (!section.isConnected || mark !== generation) return;
    entries.replaceChildren();
    if (!items.length) entries.textContent = text.empty;
    for (const listing of items) {
      const row = document.createElement('article');
      row.className = 'panel';
      row.dataset.listingEntry = '';
      const heading = document.createElement('h5');
      heading.textContent = variantNames.get(listing.variantId) ??
        [lang === 'kk' ? listing.plantNameKk : listing.plantNameRu, listing.cultivar, listing.unitCode].filter(Boolean).join(' · ');
      const state = document.createElement('p');
      state.textContent = [text.states[listing.status], listing.quantity, listing.priceKzt + ' ₸', listing.reason].filter(Boolean).join(' · ');
      row.append(heading, state);
      if (listing.status !== 'archived') {
        if (listing.status !== 'pending') action(row, text.edit, () => edit(listing));
        if (listing.status === 'draft') action(row, text.submit, async () => {
          await accountRequest('/listings/' + listing.id + '/submit', { version: listing.version });
          await reload();
          status.textContent = text.sent;
        });
        action(row, text.archive, async () => {
          await accountRequest('/listings/' + listing.id + '/archive', { version: listing.version });
          if (editing?.id === listing.id) { resetForm(); showVariants(); }
          await reload();
          status.textContent = text.archived;
        });
      }
      entries.append(row);
    }
  }

  form.elements.plantId.onchange = showVariants;
  cancel.onclick = () => { resetForm(); showVariants(); };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const input = Object.fromEntries(new FormData(form));
    const date = new Date(input.validUntil);
    if (!Number.isFinite(date.getTime())) { status.textContent = text.invalid; return; }
    const payload = { variantId: input.variantId, regionCode: input.regionCode,
      quantity: input.quantity.trim().replace(',', '.'), priceKzt: input.priceKzt.trim().replace(',', '.'),
      validUntil: date.toISOString(), ...(editing?.mediaId && { mediaId: editing.mediaId }) };
    saving = submit.disabled = true;
    try {
      if (editing) await accountRequest('/listings/' + editing.id, { ...payload, version: editing.version }, 'PATCH');
      else await accountRequest(collection, payload);
      resetForm();
      await reload();
      status.textContent = text.saved;
    } catch (error) {
      status.textContent = error.status === 422 || error.status === 400 ? text.invalid : error.status === 409 ? text.stale : text.fail;
      if (error.status === 409) await reload().catch(() => {});
    } finally {
      saving = false;
      showVariants();
    }
  });

  Promise.resolve().then(async () => {
    const plants = await catalogPlants();
    form.elements.plantId.replaceChildren(...plants.map(plant => new Option(lang === 'kk' ? plant.nameKk : plant.nameRu, plant.id)));
    form.elements.regionCode.replaceChildren(...regions.map(region => new Option(lang === 'kk' ? region.nameKk : region.nameRu, region.code)));
    form.elements.plantId.onchange = () => {
      showVariants();
      loadSelected().catch(() => { status.textContent = text.fail; });
    };
    resetForm();
    await loadSelected();
    form.querySelector('[data-listing-fields]').disabled = false;
    await reload();
  }).catch(() => { status.textContent = text.fail; });
}
