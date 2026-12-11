const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { devices, expect, test } = require('@playwright/test');
const { startAccountPreview } = require('../support/account-preview.cjs');

const liteOrigin = process.env.GITHUB_ACTIONS === 'true' && process.env.DENDRO_LITE_ORIGIN;

function runnerFixture(name) {
  const root = process.env.DENDRO_LITE_ROOT;
  if (!/^\/tmp\/dendro-lite-[0-9]+$/.test(root ?? '')) throw new Error('Expected an isolated runner directory');
  return JSON.parse(execFileSync('sudo', ['cat', root + '/live/' + name], { encoding: 'utf8' }));
}

test.describe('complete platform workflow in isolated workspaces', () => {
  test.skip(!process.env.DENDRO_ACCOUNT_BROWSER_TEST && !liteOrigin, 'Requires isolated PostgreSQL CI');

  test('registers, moderates and trades through catalog, quotes and chat in both themes', async ({ browser }) => {
    test.setTimeout(55000);
    const pg = createRequire(require.resolve('../../backend/package.json'))('pg');
    const { readLocalDatabaseUrl } = await import('../../backend/src/config.js');
    const { createToken, tokenDigest } = await import('../../backend/src/auth/crypto.js');
    const db = liteOrigin ? null :
      new pg.Client({ connectionString: readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_ci']).href });
    const preview = liteOrigin ? {
      origin: liteOrigin,
      adapter: { takeMessages: () => runnerFixture('runtime/synthetic-inbox.json').map(
        ({ address, token }) => ({ contact: { address }, token }),
      ) },
      close: async () => {},
    } : await startAccountPreview();
    const buyerContext = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const supplierContext = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const guestContext = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const staffContext = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin,
      ...(liteOrigin && { storageState: runnerFixture('fixtures/qa-admin-state.json') }) });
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
      const review = page.locator('[data-company-review]');
      await review.getByRole('button', { name: 'Отправить профиль на проверку' }).click();
      await expect(review).toContainText('Профиль на проверке');
      return id;
    }

    try {
      if (db) {
        await db.connect();
        const { rows: [moderator] } = await db.query('INSERT INTO dendro.auth_users (mfa_required) VALUES (true) RETURNING id');
        await db.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [moderator.id]);
        const token = createToken();
        await db.query(`
          INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
          VALUES ($1, $2, now() + interval '1 hour', 'mfa')
        `, [tokenDigest(token), moderator.id]);
        await staffContext.addCookies([{ name: '__Host-dendro-session', value: token, url: preview.origin,
          secure: true, httpOnly: true, sameSite: 'Strict' }]);
      }
      const buyer = await buyerContext.newPage();
      const supplier = await supplierContext.newPage();
      const moderatorPage = await staffContext.newPage();
      const guest = await guestContext.newPage();
      const buyerId = await registerCompany(buyer, 'buyer', '991240000142');
      const supplierId = await registerCompany(supplier, 'supplier', '991240000152');
      await moderatorPage.goto('/?account=api#profile');
      const moderatorPanel = moderatorPage.locator('[data-moderation]');
      async function approve(kind, subject) {
        const card = moderatorPanel.locator('[data-review-kind="' + kind + '"]').filter({ hasText: subject });
        await card.getByLabel('Причина решения').fill('Одобрено после сквозной проверки');
        await card.getByRole('button', { name: 'Одобрить', exact: true }).click();
        await expect(card).toHaveCount(0);
      }
      await approve('company', 'Тестовая сторона · buyer');
      await approve('company', 'Тестовая сторона · supplier');
      await Promise.all([buyer.reload(), supplier.reload()]);
      await expect(buyer.locator('[data-company-current]')).toContainText('Подтверждена');
      await expect(supplier.locator('[data-company-current]')).toContainText('Подтверждена');

      const listing = supplier.locator('[data-listing-form]');
      await listing.getByLabel('Количество', { exact: true }).fill('8');
      await listing.getByLabel('Цена за единицу, ₸').fill('6123,40');
      await listing.getByRole('button', { name: 'Создать предложение' }).click();
      const listingCard = supplier.locator('[data-listing-entry]');
      await expect(listingCard).toContainText('Черновик');
      await listingCard.getByRole('button', { name: 'На модерацию' }).click();
      await expect(listingCard).toContainText('На проверке');

      await guest.goto('/?catalog=api#catalog');
      await expect(guest.locator('.market-product').first()).toBeVisible();
      const approvedPrice = /6\s123,4/;
      await expect(guest.locator('.market-product-price').filter({ hasText: approvedPrice })).toHaveCount(0);
      await moderatorPage.reload();
      await approve('listing', 'Тестовая сторона · supplier');
      await guest.reload();
      await expect(guest.locator('.market-product-price').filter({ hasText: approvedPrice })).toBeVisible();
      const html = guest.locator('html');
      await expect(html).toHaveAttribute('data-theme', 'light');
      const light = await html.evaluate(node => getComputedStyle(node).getPropertyValue('--surface').trim());
      await guest.locator('#market-menu summary').click();
      await guest.locator('#theme').click();
      await expect(html).toHaveAttribute('data-theme', 'dark');
      const dark = await html.evaluate(node => getComputedStyle(node).getPropertyValue('--surface').trim());
      expect(dark).not.toBe(light);
      await expect(guest.locator('.market-product-price').filter({ hasText: approvedPrice })).toBeVisible();
      await guest.reload();
      await expect(html).toHaveAttribute('data-theme', 'dark');

      await expect(supplier.locator('html')).toHaveAttribute('data-theme', 'light');
      expect(await supplier.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(supplier.viewportSize().width);
      await supplier.locator('#market-menu summary').click();
      await supplier.locator('#theme').click();
      await expect(supplier.locator('html')).toHaveAttribute('data-theme', 'dark');
      const viewport = supplier.viewportSize().width;
      const mobileLayout = await supplier.evaluate(width => ({
        scrollWidth: document.documentElement.scrollWidth,
        overflow: Array.from(document.querySelectorAll('body *'))
          .filter(node => node.getBoundingClientRect().right > width + 1)
          .slice(0, 20)
          .map(node => [node.tagName, typeof node.className === 'string' ? node.className : '', Math.round(node.getBoundingClientRect().right)]),
      }), viewport);
      expect(mobileLayout.scrollWidth, JSON.stringify(mobileLayout.overflow)).toBeLessThanOrEqual(viewport);
      await expect(supplier.locator('[data-listing-form]')).toBeVisible();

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

      await moderatorPage.reload();
      await approve('request', title);
      const summary = await guestContext.request.get('/api/v1/requests/' + subject.id);
      expect(summary.status()).toBe(200);
      expect(Object.keys((await summary.json()).request).sort()).toEqual(
        ['categoryCodes', 'id', 'regionCode', 'requiredBy', 'title']);
      const available = await supplierContext.request.get('/api/v1/requests/' + subject.id);
      expect((await available.json()).request.items).toHaveLength(2);
      expect((await supplierContext.request.get('/api/v1/companies/' + buyerId + '/requests')).status()).toBe(404);
      expect((await buyerContext.request.get('/api/v1/companies/' + supplierId + '/listings')).status()).toBe(404);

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
      await Promise.all([buyerContext.close(), supplierContext.close(), guestContext.close(), staffContext.close()]);
      await preview.close();
      await db?.end();
    }
  });
});
