const { randomUUID } = require('node:crypto');
const { test, expect, devices } = require('@playwright/test');
const { startAccountPreview } = require('../support/account-preview.cjs');

test.describe('account preview using PostgreSQL and browser HTTPS', () => {
  test.skip(!process.env.DENDRO_ACCOUNT_BROWSER_TEST, 'Requires isolated PostgreSQL CI');
  let preview;

  test.beforeAll(async () => { preview = await startAccountPreview(); });
  test.afterAll(async () => { await preview?.close(); });

  test('confirms two accounts, isolates desktop and mobile sessions, and revokes only the recovered account', async ({ browser }) => {
    const desktop = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const mobile = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const secondDevice = await browser.newContext({ ...devices['iPhone 13'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const emailA = `browser-a-${randomUUID()}@dendro.test`;
    const emailB = `browser-b-${randomUUID()}@dendro.test`;
    const password = 'synthetic browser preview password';
    const replacement = 'new synthetic browser preview password';
    const path = '/?account=api#profile';

    const currentAccount = async context => (await context.request.get('/api/v1/me')).json();
    const menu = (page, name) => page.locator('[data-account-panel] .btns').first().getByRole('button', { name, exact: true });
    const submit = (page, name) => page.locator('[data-account-panel] form').getByRole('button', { name, exact: true });

    async function signIn(page, email, secret) {
      await page.getByLabel('Электронная почта').fill(email);
      await page.getByLabel('Пароль', { exact: true }).fill(secret);
      await submit(page, 'Войти').click();
      await expect(page.getByText('Вы вошли в аккаунт.')).toBeVisible();
    }

    async function register(page, email) {
      await page.goto(path);
      await menu(page, 'Регистрация').click();
      await page.getByLabel('Электронная почта').fill(email);
      await submit(page, 'Отправить код').click();
      await expect(page.getByLabel('Код из письма')).toBeVisible();
      const message = preview.adapter.takeMessages().find(item => item.contact.address === email);
      expect(Boolean(message)).toBe(true);
      await page.getByLabel('Код из письма').fill(message.token);
      await page.getByLabel('Новый пароль').fill(password);
      await submit(page, 'Подтвердить почту').click();
      await expect(page.getByText('Почта подтверждена. Войдите с новым паролем.')).toBeVisible();
      await signIn(page, email, password);
    }

    try {
      const a = await desktop.newPage();
      const b = await mobile.newPage();
      const a2 = await secondDevice.newPage();
      await register(a, emailA);
      await register(b, emailB);
      await a2.goto(path);
      await signIn(a2, emailA, password);
      const first = await currentAccount(desktop);
      const second = await currentAccount(mobile);
      expect(first.user.id).not.toBe(second.user.id);
      expect((await currentAccount(secondDevice)).user.id).toBe(first.user.id);
      const flags = (await desktop.cookies()).filter(cookie => cookie.name === '__Host-dendro-session')
        .map(({ httpOnly, secure, sameSite, path }) => ({ httpOnly, secure, sameSite, path }));
      expect(flags).toEqual([{ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' }]);
      expect(await a.evaluate(() => document.cookie.includes('__Host-dendro-session'))).toBe(false);
      const missingOrigin = await mobile.request.post('/api/v1/auth/logout-all', { data: {} });
      expect(missingOrigin.status()).toBe(403);
      expect((await currentAccount(mobile)).user.id).toBe(second.user.id);

      await a.getByRole('button', { name: 'Выйти', exact: true }).click();
      await menu(a, 'Восстановить пароль').click();
      await a.getByLabel('Электронная почта').fill(emailA);
      await submit(a, 'Отправить код').click();
      await expect(a.getByLabel('Код из письма')).toBeVisible();
      const message = preview.adapter.takeMessages().find(item => item.contact.address === emailA);
      expect(Boolean(message)).toBe(true);
      await a.getByLabel('Код из письма').fill(message.token);
      await a.getByLabel('Новый пароль').fill(replacement);
      await submit(a, 'Сохранить новый пароль').click();
      await expect(a.getByText('Пароль изменён. Войдите снова.')).toBeVisible();

      await a2.reload();
      await expect(a2.getByLabel('Электронная почта')).toBeVisible();
      await a2.getByLabel('Электронная почта').fill(emailA);
      await a2.getByLabel('Пароль', { exact: true }).fill(password);
      await submit(a2, 'Войти').click();
      await expect(a2.getByText('Проверьте почту и пароль.')).toBeVisible();
      await signIn(a, emailA, replacement);
      await b.reload();
      await expect(b.getByText('Вы вошли в аккаунт.')).toBeVisible();
      expect((await currentAccount(mobile)).user.id).toBe(second.user.id);
    } finally {
      await Promise.all([desktop.close(), mobile.close(), secondDevice.close()]);
    }
  });
});
