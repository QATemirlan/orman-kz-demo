const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test, expect, devices } = require('@playwright/test');

test('isolated staging serves a genuine catalog and confirms a synthetic browser account', async ({ browser }) => {
  const origin = process.env.DENDRO_STAGING_ORIGIN;
  test.skip(!origin, 'Runs only against the isolated staging stack');
  const desktop = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  const mobile = await browser.newContext({ ...devices['Pixel 7'], baseURL: origin, ignoreHTTPSErrors: true });
  const email = `stage-${randomUUID()}@dendro.test`;
  const secret = 'synthetic staging browser password';
  const inbox = join(process.env.DENDRO_STAGE_STATE, 'synthetic-inbox.json');
  const getCode = () => JSON.parse(readFileSync(inbox, 'utf8')).find(message => message.address === email && message.purpose === 'verify');

  try {
    const page = await desktop.newPage();
    await page.goto('/?catalog=api&account=api#catalog');
    await expect(page.getByRole('heading', { name: 'Тестовая сосна Тестовый компакт' })).toBeVisible();
    await page.goto('/?account=api#profile');
    await page.getByRole('button', { name: 'Регистрация', exact: true }).click();
    await page.getByLabel('Электронная почта').fill(email);
    await page.getByRole('button', { name: 'Отправить код', exact: true }).click();
    await expect.poll(() => Boolean(getCode())).toBe(true);
    await page.getByLabel('Код из письма').fill(getCode().token);
    await page.getByLabel('Новый пароль').fill(secret);
    await page.getByRole('button', { name: 'Подтвердить почту', exact: true }).click();
    await page.getByLabel('Пароль', { exact: true }).fill(secret);
    await page.locator('[data-account-panel] form').getByRole('button', { name: 'Войти', exact: true }).click();
    await expect(page.getByText('Вы вошли в аккаунт.')).toBeVisible();
    expect((await mobile.request.get('/api/v1/me')).status()).toBe(401);
  } finally {
    await Promise.all([desktop.close(), mobile.close()]);
  }
});

test('opens the staging moderator workspace from the short-lived operator fixture', async ({ browser }) => {
  const origin = process.env.DENDRO_STAGING_ORIGIN;
  test.skip(!origin, 'Runs only against the isolated staging stack');
  const state = join(process.env.DENDRO_STAGE_STATE, 'qa-admin-state.json');
  const audience = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, storageState: state });
  try {
    const page = await audience.newPage();
    await page.goto('/?account=api#profile');
    await expect(page.getByRole('heading', { name: 'Ручная модерация' })).toBeVisible();
    await expect(page.locator('[data-moderation]')).toBeVisible();
    expect((await audience.request.get('/api/v1/admin/company-reviews')).status()).toBe(200);
  } finally {
    await audience.close();
  }
});
