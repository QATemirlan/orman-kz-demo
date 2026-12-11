const { execFileSync } = require('node:child_process');
const { devices, expect, test } = require('@playwright/test');

const origin = process.env.DENDRO_LITE_ORIGIN;
const root = process.env.DENDRO_LITE_ROOT;

test('preseeded buyer and supplier sign in concurrently under the VPS memory caps', async ({ browser }) => {
  test.skip(process.env.GITHUB_ACTIONS !== 'true' || !origin, 'Requires the isolated VPS configuration');
  if (!/^\/tmp\/dendro-lite-[0-9]+$/.test(root ?? '')) throw new Error('Expected an isolated runner directory');
  const accounts = JSON.parse(execFileSync('sudo', ['cat', root + '/live/fixtures/accounts.json'], { encoding: 'utf8' }));
  const web = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  const mobile = await browser.newContext({ ...devices['Pixel 7'], baseURL: origin, ignoreHTTPSErrors: true });
  try {
    const buyer = await web.newPage();
    const supplier = await mobile.newPage();
    async function fillLogin(page, account) {
      await page.goto('/?account=api#profile');
      await page.getByLabel('Электронная почта').fill(account.email);
      await page.getByLabel('Пароль', { exact: true }).fill(account.password);
      return page.locator('[data-account-panel] form').getByRole('button', { name: 'Войти', exact: true });
    }
    const buttons = await Promise.all([fillLogin(buyer, accounts.buyer), fillLogin(supplier, accounts.supplier)]);
    await Promise.all(buttons.map(button => button.click()));
    await expect(buyer.getByRole('heading', { name: 'Синтетический покупатель staging' })).toBeVisible();
    await expect(supplier.getByRole('heading', { name: 'Синтетический поставщик staging' })).toBeVisible();
  } finally {
    await Promise.all([web.close(), mobile.close()]);
  }
});
