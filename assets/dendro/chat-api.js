import { accountRequest } from './account-api.js';

const language = {
  ru: {
    chat: 'Переписка по КП', discuss: 'Обсудить КП', close: 'Закрыть переписку', message: 'Сообщение',
    send: 'Отправить сообщение', opening: 'Подключение…', online: 'На связи', offline: 'Переподключение…',
    failure: 'Переписка временно недоступна.', denied: 'Доступ к переписке отозван.',
  },
  kk: {
    chat: 'Ұсыныс бойынша хат алмасу', discuss: 'Ұсынысты талқылау', close: 'Хат алмасуды жабу', message: 'Хабар',
    send: 'Хабар жіберу', opening: 'Қосылу…', online: 'Байланыста', offline: 'Қайта қосылу…',
    failure: 'Хат алмасу уақытша қолжетімсіз.', denied: 'Хат алмасуға рұқсат қайтарылды.',
  },
};

export function createChatPanel(parent, company, lang) {
  const text = language[lang] ?? language.ru;
  let dialog;
  let socket;
  let timer;
  let observer;
  let serial = 0;

  function disconnect() {
    serial++;
    clearTimeout(timer);
    observer?.disconnect();
    if (socket) socket.close();
    socket = null;
    dialog?.remove();
    dialog = null;
  }

  async function open(quoteId) {
    disconnect();
    const mark = serial;
    const { conversation } = await accountRequest('/companies/' + company.id + '/conversations', { quoteId });
    if (!parent.isConnected || serial !== mark) return;
    dialog = document.createElement('dialog');
    dialog.dataset.companyChat = '';
    dialog.setAttribute('aria-label', text.chat);
    dialog.innerHTML = `<section class="panel"><div class="btns"><h3>${text.chat}</h3>
      <button type="button" data-close-chat>${text.close}</button></div>
      <p class="hint" role="status">${text.opening}</p><div class="bubblelist" role="log"></div>
      <form><label>${text.message}<textarea name="text" maxlength="2000" required></textarea></label>
        <button type="submit" class="primary" disabled>${text.send}</button></form></section>`;
    parent.append(dialog);
    dialog.showModal();
    const view = dialog;
    const status = view.querySelector('[role=status]');
    const log = view.querySelector('[role=log]');
    const form = view.querySelector('form');
    const submit = form.querySelector('[type=submit]');
    const messages = new Map();
    let pending;
    let attempts = 0;
    let connecting = false;

    function paint(message) {
      if (messages.has(message.sequence)) return;
      const bubble = document.createElement('div');
      bubble.className = 'bubble' + (message.companyId === company.id ? ' mine' : '');
      bubble.textContent = message.text;
      bubble.dataset.sequence = String(message.sequence);
      const later = [...log.children].find(item => Number(item.dataset.sequence) > message.sequence);
      log.insertBefore(bubble, later ?? null);
      messages.set(message.sequence, bubble);
      log.scrollTop = log.scrollHeight;
    }

    async function synchronize() {
      // Use the last contiguous sequence to recover any gap around a reconnect.
      let after = 0;
      while (messages.has(after + 1)) after++;
      do {
        const params = new URLSearchParams({ companyId: company.id, after: String(after) });
        const result = await accountRequest('/conversations/' + conversation.id + '/messages?' + params);
        if (serial !== mark) return;
        for (const message of result.items) paint(message);
        after = result.nextCursor;
      } while (after !== null && serial === mark);
    }

    function retry() {
      if (serial !== mark) return;
      submit.disabled = true;
      if (attempts >= 4) { status.textContent = text.failure; return; }
      clearTimeout(timer);
      status.textContent = text.offline;
      timer = setTimeout(connect, 400 * ++attempts);
    }

    function connect() {
      if (serial !== mark || connecting) return;
      const url = new URL('/api/v1/conversations/' + conversation.id + '/socket', location.origin);
      url.protocol = 'wss:';
      url.searchParams.set('companyId', company.id);
      connecting = true;
      const client = new WebSocket(url);
      socket = client;
      client.onopen = async () => {
        connecting = false;
        try {
          await synchronize();
          if (serial !== mark || client.readyState !== WebSocket.OPEN) return;
          attempts = 0;
          status.textContent = text.online;
          if (pending) client.send(JSON.stringify(pending));
          else submit.disabled = false;
        } catch (error) {
          if (serial !== mark) return;
          if (error.status === 401 || error.status === 404) {
            status.textContent = text.denied;
            client.onclose = null;
            client.close();
          } else client.close();
        }
      };
      client.onmessage = event => {
        if (serial !== mark) return;
        const payload = JSON.parse(event.data);
        if (payload.type === 'message' || payload.type === 'ack') paint(payload.message);
        if (payload.type === 'ack' && payload.message.clientId === pending?.clientId) {
          pending = null;
          form.reset();
          submit.disabled = false;
        }
        if (payload.type === 'error') {
          pending = null;
          submit.disabled = false;
          status.textContent = text.failure;
        }
      };
      client.onclose = event => {
        connecting = false;
        if (serial !== mark) return;
        if (event.code === 1008) { submit.disabled = true; status.textContent = text.denied; }
        else retry();
      };
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      const body = form.elements.text.value.trim();
      if (!body || pending || socket?.readyState !== WebSocket.OPEN) return;
      pending = { type: 'send', clientId: crypto.randomUUID(), text: body };
      submit.disabled = true;
      socket.send(JSON.stringify(pending));
    });
    view.querySelector('[data-close-chat]').onclick = () => view.close();
    view.addEventListener('close', () => { if (dialog === view) disconnect(); });
    observer = new MutationObserver(() => { if (!view.isConnected) disconnect(); });
    observer.observe(document.body, { childList: true, subtree: true });
    connect();
  }

  return {
    attach(row, quoteId) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text.discuss;
      button.onclick = async () => {
        button.disabled = true;
        try { await open(quoteId); }
        catch {
          const feedback = document.createElement('p');
          feedback.setAttribute('role', 'status');
          feedback.textContent = text.failure;
          row.append(feedback);
        } finally { button.disabled = false; }
      };
      row.append(button);
    },
  };
}
