const { randomUUID } = require('node:crypto');
const { devices, expect, test } = require('@playwright/test');
const { startAccountPreview } = require('../support/account-preview.cjs');

test.describe('company workspace in different browser sessions', () => {
  test.skip(!process.env.DENDRO_ACCOUNT_BROWSER_TEST, 'Requires isolated PostgreSQL CI');
  let preview;
  test.beforeAll(async () => { preview = await startAccountPreview(); });
  test.afterAll(async () => { await preview?.close(); });

  test('creates a company, invites an employee on mobile and immediately revokes its access', async ({ browser }) => {
    const desktop = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const mobile = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const accountPath = '/?account=api#profile';
    const emailA = `org-desktop-${randomUUID()}@dendro.test`;
    const emailB = `org-mobile-${randomUUID()}@dendro.test`;
    const password = 'synthetic workspace browser password';
    const ownedLabel = 'Компания браузерных тестов';
    const otherLabel = 'Независимая компания браузерных тестов';

    async function register(page, email) {
      await page.goto(accountPath);
      const panel = page.locator('[data-account-panel]');
      await panel.getByRole('button', { name: 'Регистрация', exact: true }).click();
      await panel.getByLabel('Электронная почта').fill(email);
      await panel.getByRole('button', { name: 'Отправить код', exact: true }).click();
      await expect(panel.getByLabel('Код из письма')).toBeVisible();
      const delivery = preview.adapter.takeMessages().find(message => message.contact.address === email);
      expect(Boolean(delivery)).toBe(true);
      await panel.getByLabel('Код из письма').fill(delivery.token);
      await panel.getByLabel('Новый пароль').fill(password);
      await panel.getByRole('button', { name: 'Подтвердить почту', exact: true }).click();
      await panel.getByLabel('Пароль', { exact: true }).fill(password);
      await panel.locator('form').getByRole('button', { name: 'Войти', exact: true }).click();
      await expect(page.getByText('У вас пока нет компаний.')).toBeVisible();
    }

    async function create(page, legalName, bin) {
      await page.getByText('Новая компания', { exact: true }).click();
      const form = page.locator('[data-company-create]');
      await form.getByLabel('Юридическое название').fill(legalName);
      await form.getByLabel('БИН').fill(bin);
      await form.getByLabel('Регион').selectOption('DEMO-ALA');
      await form.getByLabel('Покупатель', { exact: true }).check();
      await form.getByLabel('Поставщик', { exact: true }).check();
      const invalid = await form.evaluate(element => [...element.elements]
        .filter(field => field.validity && !field.validity.valid).map(field => field.name));
      expect(invalid, 'invalid controls in the company form').toEqual([]);
      const outgoing = [];
      const recordRequest = request => {
        if (request.url().includes('/api/v1/')) outgoing.push(request.method() + ' ' + new URL(request.url()).pathname);
      };
      await form.evaluate(element => {
        const control = element.querySelector('button[type=submit]');
        element.dataset.owner = control.form === element ? 'form' : 'other';
        element.dataset.handler = typeof element.onsubmit;
        element.dataset.connected = String(element.isConnected);
        control.addEventListener('click', event => {
          element.dataset.click = event.defaultPrevented ? 'cancelled' : 'normal';
        });
        element.addEventListener('submit', event => {
          element.dataset.submit = event.defaultPrevented ? 'cancelled' : 'normal';
        });
      });
      const errors = [];
      const recordError = error => errors.push(error.message.split('\n')[0]);
      page.on('request', recordRequest);
      page.on('pageerror', recordError);
      const response = page.waitForResponse(result => result.request().method() === 'POST' &&
        result.url().endsWith('/api/v1/companies'), { timeout: 9000 }).catch(() => null);
      await form.getByRole('button', { name: 'Создать компанию' }).click();
      const result = await response;
      page.off('request', recordRequest);
      page.off('pageerror', recordError);
      const signals = await form.evaluate(element => ({ ...element.dataset }));
      expect(Boolean(result), JSON.stringify({ signals, outgoing, errors, status: await page.locator('[data-company-feedback]').innerText() })).toBe(true);
      const body = await result.json().catch(() => ({}));
      expect(result.status(), body.error ?? 'company creation').toBe(201);
      await expect(page.getByRole('heading', { name: legalName, exact: true })).toBeVisible();
    }

    try {
      const a = await desktop.newPage();
      const b = await mobile.newPage();
      await register(a, emailA);
      await register(b, emailB);
      await create(a, ownedLabel, '991240000112');
      await create(b, otherLabel, '991240000122');
      const companyId = await a.locator('[data-company-select]').inputValue();
      expect((await mobile.request.get('/api/v1/companies/' + companyId)).status()).toBe(404);
      await expect(b.locator('[data-company-select] option')).toHaveText([otherLabel]);

      const invite = a.locator('[data-company-invite]');
      await invite.getByLabel('Почта сотрудника').fill(emailB);
      await invite.getByLabel('Роль').selectOption('supplier');
      await invite.getByRole('button', { name: 'Пригласить сотрудника' }).click();
      await expect(a.getByText('Приглашение принято к отправке.')).toBeVisible();
      const delivery = preview.adapter.takeMessages().find(message => message.contact.address === emailB);
      expect(Boolean(delivery)).toBe(true);
      await b.getByText('Приглашение', { exact: true }).click();
      await b.getByLabel('Код приглашения').fill(delivery.token);
      await b.getByRole('button', { name: 'Принять приглашение' }).click();
      await expect(b.getByRole('heading', { name: ownedLabel, exact: true })).toBeVisible();
      await expect(b.locator('[data-company-edit]')).toHaveCount(0);
      await expect(b.locator('[data-company-invite]')).toHaveCount(0);
      expect((await mobile.request.get('/api/v1/companies/' + companyId + '/members')).status()).toBe(403);

      await a.reload();
      const employee = a.locator('[data-company-current] .panel').filter({ hasText: emailB });
      await expect(employee).toBeVisible();
      await employee.getByRole('button', { name: 'Удалить сотрудника' }).click();
      await expect(employee).toHaveCount(0);
      expect((await mobile.request.get('/api/v1/companies/' + companyId)).status()).toBe(404);
      await b.reload();
      await expect(b.locator('[data-company-select] option')).toHaveText([otherLabel]);
    } finally {
      await Promise.all([desktop.close(), mobile.close()]);
    }
  });
});
