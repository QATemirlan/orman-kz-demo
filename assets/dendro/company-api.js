import { accountRequest } from './account-api.js';

const roles = ['owner', 'manager', 'buyer', 'supplier'];
const texts = {
  ru: {
    title: 'Мои компании', name: 'Юридическое название', region: 'Регион', buyer: 'Покупатель', supplier: 'Поставщик',
    add: 'Создать компанию', save: 'Сохранить профиль', select: 'Выберите компанию', createTitle: 'Новая компания',
    inviteTitle: 'Приглашение', invite: 'Пригласить сотрудника', email: 'Почта сотрудника', role: 'Роль',
    token: 'Код приглашения', accept: 'Принять приглашение', sent: 'Приглашение принято к отправке.',
    review: 'Проверка компании', askReview: 'Отправить профиль на проверку', reviewPending: 'Профиль на проверке',
    reviewReturned: 'Профиль возвращён на доработку', reviewRejected: 'Профиль отклонён',
    team: 'Сотрудники', remove: 'Удалить сотрудника', change: 'Изменить роль', revoke: 'Отозвать приглашение',
    loaded: 'Профиль компании загружен.', empty: 'У вас пока нет компаний.', busy: 'Подождите…', ok: 'Данные обновлены.',
    denied: 'Действие недоступно для вашей роли.', invalid: 'Проверьте данные или срок приглашения.',
    lastOwner: 'В компании должен остаться владелец.', unavailable: 'Компании временно недоступны.',
    roles: { owner: 'Владелец', manager: 'Менеджер', buyer: 'Покупатель', supplier: 'Поставщик' },
    statuses: { draft: 'Черновик', verified: 'Подтверждена', suspended: 'Приостановлена' },
  },
  kk: {
    title: 'Менің компанияларым', name: 'Заңды атауы', region: 'Өңір', buyer: 'Сатып алушы', supplier: 'Жеткізуші',
    add: 'Компания құру', save: 'Профильді сақтау', select: 'Компанияны таңдаңыз', createTitle: 'Жаңа компания',
    inviteTitle: 'Шақыру', invite: 'Қызметкерді шақыру', email: 'Қызметкердің поштасы', role: 'Рөл',
    token: 'Шақыру коды', accept: 'Шақыруды қабылдау', sent: 'Шақыру жіберуге қабылданды.',
    review: 'Компанияны тексеру', askReview: 'Профильді тексеруге жіберу', reviewPending: 'Профиль тексерілуде',
    reviewReturned: 'Профиль түзетуге қайтарылды', reviewRejected: 'Профиль қабылданбады',
    team: 'Қызметкерлер', remove: 'Қызметкерді шығару', change: 'Рөлді өзгерту', revoke: 'Шақыруды қайтарып алу',
    loaded: 'Компания профилі жүктелді.', empty: 'Компанияларыңыз әлі жоқ.', busy: 'Күтіңіз…', ok: 'Деректер жаңартылды.',
    denied: 'Рөліңіз үшін әрекет қолжетімсіз.', invalid: 'Деректерді немесе шақыру мерзімін тексеріңіз.',
    lastOwner: 'Компанияда кемінде бір иесі қалуы керек.', unavailable: 'Компаниялар уақытша қолжетімсіз.',
    roles: { owner: 'Иесі', manager: 'Менеджер', buyer: 'Сатып алушы', supplier: 'Жеткізуші' },
    statuses: { draft: 'Жоба', verified: 'Расталды', suspended: 'Тоқтатылды' },
  },
};

function formContent(text, editing) {
  return `<label>${text.name}<input name="legalName" maxlength="160" required></label>
    ${editing ? '' : '<label>БИН<input name="bin" inputmode="numeric" pattern="[0-9]{12}" maxlength="12" required></label>'}
    <label>${text.region}<select name="regionCode" required></select></label>
    <div class="btns">
      <label><input name="buyer" type="checkbox">${text.buyer}</label>
      <label><input name="supplier" type="checkbox">${text.supplier}</label>
    </div>
    <button class="primary" type="submit">${editing ? text.save : text.add}</button>`;
}

async function readRegions() {
  const regions = [];
  let cursor = null;
  do {
    const page = await accountRequest('/reference/regions?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    regions.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return regions;
}

export function renderCompanies(parent, lang, renderSupplier) {
  const text = texts[lang] ?? texts.ru;
  const root = document.createElement('section');
  root.dataset.companies = '';
  root.innerHTML = `<h2>${text.title}</h2><p role="status" data-company-feedback>${text.busy}</p>
    <label>${text.select}<select data-company-select></select></label>
    <div data-company-current></div>
    <details><summary>${text.createTitle}</summary><form data-company-create>${formContent(text, false)}</form></details>
    <details><summary>${text.inviteTitle}</summary><form data-company-accept>
      <label>${text.token}<input name="token" autocomplete="one-time-code" maxlength="43" required></label>
      <button type="submit">${text.accept}</button></form></details>`;
  parent.append(root);
  const status = root.querySelector('[data-company-feedback]');
  const selector = root.querySelector('[data-company-select]');
  const current = root.querySelector('[data-company-current]');
  let companies = [];
  let regions = [];
  let generation = 0;

  function errorText(error) {
    if (error.code === 'last_owner') return text.lastOwner;
    if (error.status === 403 || error.status === 404) return text.denied;
    if ([400, 409, 422].includes(error.status)) return text.invalid;
    return text.unavailable;
  }

  function bind(form, work) {
    let pending = false;
    const button = form.querySelector('[type=submit]');
    async function submit() {
      if (pending || !form.reportValidity()) return;
      pending = true;
      button.disabled = true;
      status.textContent = text.busy;
      try {
        await work(Object.fromEntries(new FormData(form)));
      } catch (error) {
        status.textContent = errorText(error);
      } finally {
        pending = false;
        button.disabled = false;
      }
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      void submit();
    });
  }

  function setRegionOptions(form, value) {
    form.elements.regionCode.replaceChildren(...regions.map(region =>
      new Option(lang === 'kk' ? region.nameKk : region.nameRu, region.code)));
    if (value) form.elements.regionCode.value = value;
  }

  function profileInput(form, input) {
    return { legalName: input.legalName.trim(), regionCode: input.regionCode,
      buyer: form.elements.buyer.checked, supplier: form.elements.supplier.checked };
  }

  function rolesFor(select) {
    select.replaceChildren(...roles.map(role => new Option(text.roles[role], role)));
  }

  function showMember(entry, section, path, canEdit) {
    const row = document.createElement('div');
    row.className = 'panel';
    const label = document.createElement('strong');
    label.textContent = entry.email ?? text.roles[entry.role];
    row.append(label);
    if (canEdit) {
      const form = document.createElement('form');
      form.innerHTML = `<label>${text.role}<select name="role"></select></label>
        <div class="btns"><button type="submit">${text.change}</button><button type="button">${text.remove}</button></div>`;
      rolesFor(form.elements.role);
      form.elements.role.value = entry.role;
      const memberRoute = path + '/members/' + entry.userId;
      bind(form, async input => {
        await accountRequest(memberRoute, input, 'PATCH');
        await refresh(selector.value);
      });
      form.querySelector('[type=button]').onclick = async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await accountRequest(memberRoute, {}, 'DELETE');
          await refresh(selector.value);
        } catch (error) {
          status.textContent = errorText(error);
        } finally {
          button.disabled = false;
        }
      };
      row.append(form);
    } else {
      row.append(document.createTextNode(' · ' + text.roles[entry.role]));
    }
    section.append(row);
  }

  async function showReview(company, path, mark) {
    let review;
    try {
      review = (await accountRequest(path + '/review')).review;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (!root.isConnected || mark !== generation) return;
    const section = document.createElement('section');
    section.dataset.companyReview = '';
    const heading = document.createElement('h4');
    heading.textContent = text.review;
    section.append(heading);
    if (review) {
      const caption = document.createElement('p');
      const states = { pending: text.reviewPending, returned: text.reviewReturned, rejected: text.reviewRejected };
      caption.textContent = [states[review.status], review.reason].filter(Boolean).join(' · ');
      section.append(caption);
    }
    if (company.role === 'owner' && review?.status !== 'pending') {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text.askReview;
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await accountRequest(path + '/review', {});
          await refresh(company.id);
        } catch (error) {
          status.textContent = errorText(error);
        } finally {
          button.disabled = false;
        }
      });
      section.append(button);
    }
    current.append(section);
  }

  async function show() {
    const mark = ++generation;
    const company = companies.find(item => item.id === selector.value);
    current.replaceChildren();
    if (!company) {
      status.textContent = text.empty;
      return;
    }
    const title = document.createElement('h3');
    title.textContent = company.legalName;
    const description = document.createElement('p');
    description.textContent = [company.bin, text.statuses[company.status], text.roles[company.role],
      company.buyer ? text.buyer : '', company.supplier ? text.supplier : ''].filter(Boolean).join(' · ');
    current.append(title, description);
    if (renderSupplier) renderSupplier(current, company, regions, lang);
    const path = '/companies/' + company.id;
    const canManage = ['owner', 'manager'].includes(company.role);
    if (canManage && company.status === 'draft') {
      const form = document.createElement('form');
      form.dataset.companyEdit = '';
      form.innerHTML = formContent(text, true);
      form.elements.legalName.value = company.legalName;
      form.elements.buyer.checked = company.buyer;
      form.elements.supplier.checked = company.supplier;
      setRegionOptions(form, company.regionCode);
      bind(form, async input => {
        await accountRequest(path, profileInput(form, input), 'PATCH');
        await refresh(company.id);
      });
      current.append(form);
    }
    if (company.role === 'owner' && company.status !== 'suspended') {
      const form = document.createElement('form');
      form.dataset.companyInvite = '';
      form.innerHTML = `<label>${text.email}<input name="email" type="email" maxlength="254" required></label>
        <label>${text.role}<select name="role"></select></label>
        <button type="submit">${text.invite}</button>`;
      rolesFor(form.elements.role);
      form.elements.role.value = 'supplier';
      bind(form, async input => {
        const { invitation } = await accountRequest(path + '/invitations', input);
        status.textContent = text.sent;
        form.reset();
        form.elements.role.value = 'supplier';
        form.querySelector('[data-revoke-invitation]')?.remove();
        const revoke = document.createElement('button');
        revoke.type = 'button';
        revoke.dataset.revokeInvitation = '';
        revoke.textContent = text.revoke;
        revoke.onclick = async () => {
          revoke.disabled = true;
          try {
            await accountRequest(path + '/invitations/' + invitation.id, {}, 'DELETE');
            revoke.remove();
            status.textContent = text.ok;
          } catch (error) {
            revoke.disabled = false;
            status.textContent = errorText(error);
          }
        };
        form.append(revoke);
      });
      current.append(form);
    }
    if (canManage) {
      const { members } = await accountRequest(path + '/members');
      if (!root.isConnected || mark !== generation) return;
      const section = document.createElement('section');
      const heading = document.createElement('h4');
      heading.textContent = text.team;
      section.append(heading);
      for (const member of members) showMember(member, section, path, company.role === 'owner');
      current.append(section);
    }
    if (canManage && company.status === 'draft') await showReview(company, path, mark);
    if (mark === generation) status.textContent = text.loaded;
  }

  async function refresh(preferred) {
    const response = await accountRequest('/companies');
    if (!root.isConnected) return;
    companies = response.companies;
    selector.replaceChildren(...companies.map(item => new Option(item.legalName, item.id)));
    if (companies.some(item => item.id === preferred)) selector.value = preferred;
    selector.disabled = companies.length === 0;
    await show();
  }

  const create = root.querySelector('[data-company-create]');
  bind(create, async input => {
    const { company } = await accountRequest('/companies', { ...profileInput(create, input), bin: input.bin.trim() });
    create.reset();
    create.closest('details').open = false;
    await refresh(company.id);
  });
  const accept = root.querySelector('[data-company-accept]');
  bind(accept, async input => {
    const { companyId } = await accountRequest('/company-invitations/accept', { token: input.token.trim() });
    accept.reset();
    await refresh(companyId);
  });
  selector.onchange = () => show().catch(error => { status.textContent = errorText(error); });
  Promise.resolve().then(async () => {
    regions = await readRegions();
    setRegionOptions(create);
    await refresh();
  }).catch(error => { status.textContent = errorText(error); });
}
