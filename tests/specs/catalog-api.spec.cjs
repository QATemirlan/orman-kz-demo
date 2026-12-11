const { test, expect } = require('@playwright/test');

test('renders the API catalog in the existing grid, list and supplier view', async ({ page }) => {
  test.skip(!process.env.DENDRO_CATALOG_API_PORT, 'An isolated PostgreSQL preview supplies real API data in backend CI');
  const catalogResponse = page.waitForResponse(response => response.url().endsWith('/api/v1/market/catalog'));
  await page.goto('/?catalog=api#catalog/conifers');
  const catalog = await catalogResponse;
  expect(catalog.status()).toBe(200);
  const { items } = await catalog.json();
  expect(items.map(item => item.id)).toEqual(['00000000-0000-4000-8000-000000000112']);
  await expect(page.getByRole('heading', { name: 'Тестовая сосна Тестовый компакт' })).toBeVisible();
  await expect(page.locator('.market-product-stock')).toContainText('5 Тестовая штука');
  await expect(page.locator('.market-product-price')).toContainText(/1\s350,5/);

  await page.getByRole('button', { name: 'Список' }).click();
  await expect(page.locator('.stock-row')).toHaveCount(1);
  await expect(page.locator('.stock-row')).toContainText('Синтетический поставщик API');
  await page.getByRole('link', { name: 'Синтетический поставщик API' }).click();
  await expect(page.getByRole('heading', { name: 'Синтетический поставщик API' })).toBeVisible();
  await expect(page.locator('.stock-row')).toHaveCount(1);

  expect((await page.request.post('/api/v1/market/catalog')).status()).toBe(405);
  expect((await page.request.get('/api/v1/admin/listing-reviews')).status()).toBe(404);
});

test('shows the unavailable state for a failed preview request without demo inventory', async ({ page }) => {
  await page.route('**/api/v1/market/catalog', route => route.fulfill({ status: 503, body: '' }));
  await page.goto('/?catalog=api#catalog');
  await expect(page.getByText('Каталог временно недоступен. Обновите страницу.')).toBeVisible();
  await expect(page.locator('.market-product')).toHaveCount(0);
});
