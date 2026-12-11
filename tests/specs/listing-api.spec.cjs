const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { devices, expect, test } = require('@playwright/test');
const { startAccountPreview } = require('../support/account-preview.cjs');

test.describe('supplier listings in the existing account UI', () => {
  test.skip(!process.env.DENDRO_ACCOUNT_BROWSER_TEST, 'Requires isolated PostgreSQL CI');

  test('creates, edits and submits a listing without exposing it to a separate mobile account', async ({ browser }) => {
    const fixtureRequire = createRequire(require.resolve('../../backend/package.json'));
    const pg = fixtureRequire('pg');
    const { readLocalDatabaseUrl } = await import('../../backend/src/config.js');
    const db = new pg.Client({ connectionString: readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_ci']).href });
    const preview = await startAccountPreview();
    const desktop = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const mobile = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const password = 'synthetic supplier browser password';

    async function register(page) {
      const email = `supplier-${randomUUID()}@dendro.test`;
      await page.goto('/?account=api#profile');
      await page.getByRole('button', { name: 'Регистрация', exact: true }).click();
      await page.getByLabel('Электронная почта').fill(email);
      await page.getByRole('button', { name: 'Отправить код', exact: true }).click();
      await expect(page.getByLabel('Код из письма')).toBeVisible();
      const message = preview.adapter.takeMessages().find(item => item.contact.address === email);
      expect(Boolean(message)).toBe(true);
      await page.getByLabel('Код из письма').fill(message.token);
      await page.getByLabel('Новый пароль').fill(password);
      await page.getByRole('button', { name: 'Подтвердить почту', exact: true }).click();
      await page.getByLabel('Пароль', { exact: true }).fill(password);
      await page.locator('[data-account-panel] form').getByRole('button', { name: 'Войти', exact: true }).click();
      await expect(page.getByText('У вас пока нет компаний.')).toBeVisible();
    }

    try {
      await db.connect();
      const seller = await desktop.newPage();
      const buyer = await mobile.newPage();
      await register(seller);
      await register(buyer);
      await seller.getByText('Новая компания', { exact: true }).click();
      const companyForm = seller.locator('[data-company-create]');
      await companyForm.getByLabel('Юридическое название').fill('Компания тестового наличия');
      await companyForm.getByLabel('БИН').fill('991240000132');
      await companyForm.getByLabel('Регион').selectOption('DEMO-ALA');
      await companyForm.getByLabel('Поставщик', { exact: true }).check();
      await companyForm.getByRole('button', { name: 'Создать компанию' }).click();
      await expect(seller.getByText('Перед созданием предложений подтвердите компанию.')).toBeVisible();
      const companyId = await seller.locator('[data-company-select]').inputValue();
      await db.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [companyId]);

      await seller.reload();
      const form = seller.locator('[data-listing-form]');
      await form.getByLabel('Количество', { exact: true }).fill('8');
      await form.getByLabel('Цена за единицу, ₸').fill('6123,40');
      await form.getByRole('button', { name: 'Создать предложение' }).click();
      const row = seller.locator('[data-listing-entry]');
      await expect(row).toContainText('Черновик');
      expect((await mobile.request.get('/api/v1/companies/' + companyId + '/listings')).status()).toBe(404);

      await row.getByRole('button', { name: 'Редактировать' }).click();
      await form.getByLabel('Количество', { exact: true }).fill('9');
      await form.getByRole('button', { name: 'Сохранить версию' }).click();
      await expect(row).toContainText('9.000000');
      await row.getByRole('button', { name: 'На модерацию' }).click();
      await expect(row).toContainText('На проверке');

      await buyer.goto('/?catalog=api#catalog');
      await expect(buyer.getByRole('heading', { name: 'Тестовая сосна Тестовый компакт' })).toBeVisible();
      await expect(buyer.locator('.market-product-price')).not.toContainText(/6\s123,4/);
    } finally {
      await Promise.all([desktop.close(), mobile.close()]);
      await preview.close();
      await db.end();
    }
  });
});
