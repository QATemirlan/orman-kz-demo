const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { devices, expect, test } = require('@playwright/test');
const { startAccountPreview } = require('../support/account-preview.cjs');

test.describe('buyer requests and supplier quotes in browser workspaces', () => {
  test.skip(!process.env.DENDRO_ACCOUNT_BROWSER_TEST, 'Requires isolated PostgreSQL CI');

  test('uses private quotes and persisted WebSocket chat across desktop and mobile', async ({ browser }) => {
    const pg = createRequire(require.resolve('../../backend/package.json'))('pg');
    const { readLocalDatabaseUrl } = await import('../../backend/src/config.js');
    const { createToken, tokenDigest } = await import('../../backend/src/auth/crypto.js');
    const db = new pg.Client({ connectionString: readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_ci']).href });
    const preview = await startAccountPreview();
    const buyerContext = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const supplierContext = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const guestContext = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const password = 'synthetic trading browser password';
    const title = 'Закупка браузерных тестов';

    async function registerCompany(page, side, bin) {
      const email = `trade-${side}-${randomUUID()}@dendro.test`;
      await page.goto('/?account=api#profile');
      await page.getByRole('button', { name: 'Регистрация', exact: true }).click();
      await page.getByLabel('Электронная почта').fill(email);
      await page.getByRole('button', { name: 'Отправить код', exact: true }).click();
      await expect(page.getByLabel('Код из письма')).toBeVisible();
      const delivery = preview.adapter.takeMessages().find(item => item.contact.address === email);
      expect(Boolean(delivery)).toBe(true);
      await page.getByLabel('Код из письма').fill(delivery.token);
      await page.getByLabel('Новый пароль').fill(password);
      await page.getByRole('button', { name: 'Подтвердить почту', exact: true }).click();
      await page.getByLabel('Пароль', { exact: true }).fill(password);
      await page.locator('[data-account-panel] form').getByRole('button', { name: 'Войти', exact: true }).click();
      await expect(page.getByText('У вас пока нет компаний.')).toBeVisible();
      await page.getByText('Новая компания', { exact: true }).click();
      const form = page.locator('[data-company-create]');
      await form.getByLabel('Юридическое название').fill('Тестовая сторона · ' + side);
      await form.getByLabel('БИН').fill(bin);
      await form.getByLabel('Регион').selectOption('DEMO-ALA');
      await form.getByLabel(side === 'buyer' ? 'Покупатель' : 'Поставщик', { exact: true }).check();
      await form.getByRole('button', { name: 'Создать компанию' }).click();
      await expect(page.getByRole('heading', { name: 'Тестовая сторона · ' + side })).toBeVisible();
      const id = await page.locator('[data-company-select]').inputValue();
      await db.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [id]);
      await page.reload();
      return id;
    }

    try {
      await db.connect();
      const buyer = await buyerContext.newPage();
      const supplier = await supplierContext.newPage();
      const buyerId = await registerCompany(buyer, 'buyer', '991240000142');
      const supplierId = await registerCompany(supplier, 'supplier', '991240000152');
      const form = buyer.locator('[data-buyer-request]');
      await form.getByLabel('Название заявки').fill(title);
      await form.getByLabel('Принимать частичные предложения').check();
      await form.getByRole('button', { name: 'Добавить строку' }).click();
      const rows = form.locator('[data-request-line]');
      await rows.nth(0).getByLabel('Описание растения').fill('Синтетическая строка сосны');
      await rows.nth(0).getByLabel('Количество', { exact: true }).fill('5');
      await rows.nth(0).getByLabel('Единица измерения').selectOption('DEMO-PIECE');
      await rows.nth(1).getByLabel('Описание растения').fill('Синтетическая строка изгороди');
      await rows.nth(1).getByLabel('Количество', { exact: true }).fill('2,5');
      await rows.nth(1).getByLabel('Единица измерения').selectOption('DEMO-METER');
      await form.getByRole('button', { name: 'Создать заявку' }).click();

      const entry = buyer.locator('[data-buyer-request-entry]').filter({ hasText: title });
      await expect(entry).toContainText('Черновик');
      await entry.getByRole('button', { name: 'Отправить заявку на проверку' }).click();
      await expect(entry).toContainText('На проверке');
      const { items } = await (await buyerContext.request.get('/api/v1/companies/' + buyerId + '/requests')).json();
      const subject = items.find(item => item.title === title);
      expect((await supplierContext.request.get('/api/v1/requests/' + subject.id)).status()).toBe(404);

      const { rows: [moderator] } = await db.query('INSERT INTO dendro.auth_users (mfa_required) VALUES (true) RETURNING id');
      await db.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [moderator.id]);
      const token = createToken();
      await db.query(`
        INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
        VALUES ($1, $2, now() + interval '1 hour', 'mfa')
      `, [tokenDigest(token), moderator.id]);
      const approved = await fetch(preview.apiOrigin + '/api/v1/admin/request-reviews/' + subject.id + '/decision', {
        method: 'POST', headers: { Origin: preview.origin, Cookie: '__Host-dendro-session=' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: subject.version, decision: 'approved', reason: 'Синтетический сценарий' }),
      });
      expect(approved.status).toBe(200);

      await supplier.reload();
      await supplier.locator('[data-request-for-quote]').selectOption(subject.id);
      const quote = supplier.locator('[data-quote-form]');
      const firstLine = quote.locator('[data-quote-line="1"]');
      await firstLine.getByLabel('Количество', { exact: true }).fill('2');
      await firstLine.getByLabel('Цена за единицу, ₸').fill('125,50');
      await quote.getByLabel('Доставка, ₸').fill('100');
      await quote.getByLabel('Условия').fill('Синтетическое КП с доставкой');
      await quote.getByRole('button', { name: 'Отправить КП' }).click();
      await expect(supplier.locator('[data-supplier-quotes]')).toContainText('351.00 ₸');

      await entry.getByRole('button', { name: 'Полученные КП' }).click();
      await expect(entry.locator('[data-received-quotes]')).toContainText('Синтетическое КП с доставкой');
      await expect(entry.locator('[data-received-quotes]')).toContainText('351.00 ₸');
      expect((await supplierContext.request.get('/api/v1/companies/' + buyerId + '/requests/' + subject.id + '/quotes')).status()).toBe(404);
      expect((await guestContext.request.get('/api/v1/companies/' + supplierId + '/quotes')).status()).toBe(401);

      await entry.getByRole('button', { name: 'Обсудить КП' }).click();
      await supplier.locator('[data-supplier-quotes]').getByRole('button', { name: 'Обсудить КП' }).click();
      const buyerChat = buyer.getByRole('dialog', { name: 'Переписка по КП' });
      const supplierChat = supplier.getByRole('dialog', { name: 'Переписка по КП' });
      await expect(buyerChat.getByRole('status')).toHaveText('На связи');
      await expect(supplierChat.getByRole('status')).toHaveText('На связи');
      await buyerChat.getByLabel('Сообщение', { exact: true }).fill('Уточните условия тестовой доставки');
      await buyerChat.getByRole('button', { name: 'Отправить сообщение' }).click();
      await expect(supplierChat.getByRole('log')).toContainText('Уточните условия тестовой доставки');
      await supplier.reload();
      await supplier.locator('[data-supplier-quotes]').getByRole('button', { name: 'Обсудить КП' }).click();
      await expect(supplierChat.getByRole('log')).toContainText('Уточните условия тестовой доставки');
      await supplierChat.getByLabel('Сообщение', { exact: true }).fill('Подтверждаем дату в тестовой переписке');
      await supplierChat.getByRole('button', { name: 'Отправить сообщение' }).click();
      await expect(buyerChat.getByRole('log')).toContainText('Подтверждаем дату в тестовой переписке');

      const dialogs = await (await buyerContext.request.get('/api/v1/companies/' + buyerId + '/conversations')).json();
      const id = dialogs.items.find(thread => thread.requestId === subject.id).id;
      const sequences = await buyer.evaluate(({ id, company }) => new Promise((resolve, reject) => {
        const address = new URL('/api/v1/conversations/' + id + '/socket?companyId=' + company, location.origin);
        address.protocol = 'wss:';
        const connection = new WebSocket(address);
        const input = JSON.stringify({ type: 'send', clientId: crypto.randomUUID(), text: 'Один ответ после повтора' });
        const received = [];
        connection.onopen = () => connection.send(input);
        connection.onerror = () => reject(new Error('WebSocket did not connect'));
        connection.onmessage = event => {
          const payload = JSON.parse(event.data);
          if (payload.type === 'message') return;
          if (payload.type !== 'ack') {
            connection.close();
            reject(new Error('Expected confirmation, received ' + (payload.error ?? payload.type)));
            return;
          }
          received.push(payload.message.sequence);
          if (received.length === 1) connection.send(input);
          else { connection.close(); resolve(received); }
        };
      }), { id, company: buyerId });
      expect(sequences[0]).toBe(sequences[1]);
      const history = await (await buyerContext.request.get('/api/v1/conversations/' + id + '/messages?companyId=' + buyerId)).json();
      expect(history.items.filter(item => item.text === 'Один ответ после повтора')).toHaveLength(1);
      expect((await guestContext.request.get('/api/v1/conversations/' + id + '/messages?companyId=' + buyerId)).status()).toBe(401);
      expect((await supplierContext.request.get('/api/v1/conversations/' + id + '/messages?companyId=' + buyerId)).status()).toBe(404);
      const logout = await supplierContext.request.post('/api/v1/auth/logout-all', {
        headers: { Origin: preview.origin }, data: {},
      });
      expect(logout.status()).toBe(204);
      await buyerChat.getByLabel('Сообщение', { exact: true }).fill('Дополнение после выхода поставщика');
      await buyerChat.getByRole('button', { name: 'Отправить сообщение' }).click();
      await expect(supplierChat.getByRole('status')).toHaveText('Доступ к переписке отозван.');
      await expect(supplierChat.getByRole('log')).not.toContainText('Дополнение после выхода поставщика');
    } finally {
      await Promise.all([buyerContext.close(), supplierContext.close(), guestContext.close()]);
      await preview.close();
      await db.end();
    }
  });
});
