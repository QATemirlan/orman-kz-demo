const messages = {
  ru: {
    heading: 'Личный кабинет', intro: 'Войдите или подтвердите электронную почту.',
    login: 'Войти', register: 'Регистрация', recover: 'Восстановить пароль',
    email: 'Электронная почта', password: 'Пароль', newPassword: 'Новый пароль', code: 'Код из письма',
    send: 'Отправить код', verify: 'Подтвердить почту', reset: 'Сохранить новый пароль',
    sent: 'Если запрос принят, используйте код из письма.',
    confirmed: 'Почта подтверждена. Войдите с новым паролем.', changed: 'Пароль изменён. Войдите снова.',
    active: 'Вы вошли в аккаунт.', logout: 'Выйти', logoutAll: 'Выйти на всех устройствах',
    denied: 'Проверьте почту и пароль.', invalid: 'Проверьте введённые данные или запросите новый код.',
    throttled: 'Слишком много попыток. Попробуйте позже.', unavailable: 'Аккаунт временно недоступен. Попробуйте позже.',
    busy: 'Подождите…', signedOut: 'Сессия завершена. Войдите снова.',
  },
  kk: {
    heading: 'Жеке кабинет', intro: 'Кіріңіз немесе электрондық поштаңызды растаңыз.',
    login: 'Кіру', register: 'Тіркелу', recover: 'Құпиясөзді қалпына келтіру',
    email: 'Электрондық пошта', password: 'Құпиясөз', newPassword: 'Жаңа құпиясөз', code: 'Хаттағы код',
    send: 'Код жіберу', verify: 'Поштаны растау', reset: 'Жаңа құпиясөзді сақтау',
    sent: 'Сұрау қабылданса, хаттағы кодты енгізіңіз.',
    confirmed: 'Пошта расталды. Жаңа құпиясөзбен кіріңіз.', changed: 'Құпиясөз өзгертілді. Қайта кіріңіз.',
    active: 'Аккаунтқа кірдіңіз.', logout: 'Шығу', logoutAll: 'Барлық құрылғыдан шығу',
    denied: 'Пошта мен құпиясөзді тексеріңіз.', invalid: 'Деректерді тексеріңіз немесе жаңа код сұраңыз.',
    throttled: 'Тым көп әрекет жасалды. Кейінірек қайталаңыз.', unavailable: 'Аккаунт уақытша қолжетімсіз. Кейінірек қайталаңыз.',
    busy: 'Күтіңіз…', signedOut: 'Сессия аяқталды. Қайта кіріңіз.',
  },
};

export async function accountRequest(path, payload, method = payload === undefined ? 'GET' : 'POST') {
  const response = await fetch('/api/v1' + path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
    ...(payload !== undefined && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw Object.assign(new Error('Account request failed'), { status: response.status, code: failure?.error });
  }
  return response.status === 204 ? null : response.json();
}

function errorMessage(error, text, mode) {
  if (error.status === 429) return text.throttled;
  if (error.status === 401 && mode === 'login') return text.denied;
  if (error.status === 400) return text.invalid;
  return text.unavailable;
}

export function renderAccount(main, heading, lang = 'ru', onAuthenticated) {
  const text = messages[lang] ?? messages.ru;
  main.innerHTML = heading(text.heading, text.intro) + '<section class="panel" data-account-panel></section>';
  const panel = main.querySelector('[data-account-panel]');
  panel.lang = lang;
  let email = '';
  const emailField = `<label>${text.email}<input name="email" type="email" autocomplete="username" required maxlength="254"></label>`;
  const passwordField = isNew => `<label>${isNew ? text.newPassword : text.password}
    <input name="password" type="password" autocomplete="${isNew ? 'new-password' : 'current-password'}"
      required ${isNew ? 'minlength="15"' : ''} maxlength="128"></label>`;
  const codeField = `<label>${text.code}<input name="token" type="text" autocomplete="one-time-code"
    pattern="[A-Za-z0-9_\\-]{43}" maxlength="43" spellcheck="false" required></label>`;
  const modes = {
    login: { fields: emailField + passwordField(false), submit: text.login, route: '/auth/login', next: 'active' },
    register: { fields: emailField, submit: text.send, route: '/auth/register', next: 'verify', message: text.sent },
    recover: { fields: emailField, submit: text.send, route: '/auth/recover', next: 'reset', message: text.sent },
    verify: { fields: codeField + passwordField(true), submit: text.verify, route: '/auth/verify', next: 'login', message: text.confirmed },
    reset: { fields: codeField + passwordField(true), submit: text.reset, route: '/auth/reset', next: 'login', message: text.changed },
  };

  function show(mode, note = '') {
    if (!panel.isConnected) return;
    const menu = ['login', 'register', 'recover'].map(key =>
      `<button type="button" data-mode="${key}" aria-pressed="${mode === key}">${text[key]}</button>`).join('');
    panel.innerHTML = mode === 'active'
      ? `<div class="btns"><button type="button" data-logout="logout">${text.logout}</button>
        <button type="button" data-logout="logout-all">${text.logoutAll}</button></div><p role="status">${text.active}</p>`
      : `<div class="btns">${menu}</div><form class="form">
        ${modes[mode].fields}<div class="btns"><button class="primary" type="submit">${modes[mode].submit}</button></div>
        </form><p class="hint" role="status"></p>`;
    const status = panel.querySelector('[role=status]');
    if (mode !== 'active') status.textContent = note;
    if (mode === 'active' && onAuthenticated) onAuthenticated(panel);
    const form = panel.querySelector('form');
    if (form?.elements.email) form.elements.email.value = email;
    for (const button of panel.querySelectorAll('[data-mode]')) {
      button.onclick = () => {
        show(button.dataset.mode);
        panel.querySelector('form input')?.focus();
      };
    }
    if (form) form.onsubmit = async event => {
      event.preventDefault();
      const submit = form.querySelector('[type=submit]');
      if (submit.disabled) return;
      const data = Object.fromEntries(new FormData(form));
      if (data.email !== undefined) email = data.email;
      if (data.token !== undefined) data.token = data.token.trim();
      submit.disabled = true;
      status.textContent = text.busy;
      try {
        await accountRequest(modes[mode].route, data);
        if (form.isConnected) show(modes[mode].next, modes[mode].message);
      } catch (error) {
        status.textContent = errorMessage(error, text, mode);
      } finally {
        submit.disabled = false;
      }
    };
    for (const button of panel.querySelectorAll('[data-logout]')) {
      button.onclick = async () => {
        if (button.disabled) return;
        for (const item of panel.querySelectorAll('[data-logout]')) item.disabled = true;
        try {
          await accountRequest('/auth/' + button.dataset.logout, {});
          show('login', text.signedOut);
        } catch (error) {
          if (error.status === 401) show('login', text.signedOut);
          else {
            status.textContent = errorMessage(error, text, mode);
            for (const item of panel.querySelectorAll('[data-logout]')) item.disabled = false;
          }
        }
      };
    }
  }

  panel.innerHTML = `<p role="status">${text.busy}</p>`;
  accountRequest('/me').then(() => show('active'), error => {
    show('login', error.status === 401 ? '' : text.unavailable);
  });
}
