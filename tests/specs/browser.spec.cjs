const { test, expect } = require('@playwright/test');

test('renders the home page, catalog and filtered request list', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Растения для\s*большого бизнеса/);

  await page.goto('/#catalog/conifers');
  await expect(page.getByRole('button', { name: 'Сетка', exact: true })).toBeVisible();
  const listView = page.getByRole('button', { name: 'Список', exact: true });
  await listView.click();
  await expect(listView).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(listView).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/#feed');
  const search = page.getByRole('searchbox', { name: 'Поиск закупок' });
  await search.fill('Туя');
  await expect(page.locator('#results')).toContainText('Туя');
  await search.fill('нет такого растения для проверки');
  await expect(page.locator('#results')).toContainText('Подходящих закупок нет');
});

test('routes a public offer to the account and explains a pilot outage', async ({ page }) => {
  await page.route('https://*.app.github.dev/public/info', route => route.abort());
  await page.goto('/#lot/garden');
  await page.getByRole('button', { name: 'Предложить цену / отправить КП' }).click();
  await expect(page).toHaveURL(/#profile$/);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.locator('main').getByRole('status')).toContainText('Кабинет временно недоступен');
});

test('renders navigation at a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const menu = page.locator('#market-menu');
  await menu.locator('summary').click();
  await expect(menu).toHaveAttribute('open', '');
  await menu.getByRole('link', { name: 'Питомники', exact: true }).click();
  await expect(page).toHaveURL(/#nurseries$/);
  await expect(page.locator('.directory--nurseries').getByRole('article').first()).toBeVisible();
  await expect(menu).toHaveJSProperty('open', false);
});

test('validates and saves a partial quote within its demo browser context', async ({ page, browser, baseURL }) => {
  await page.goto('/demo/#lot/garden');
  await page.getByRole('button', { name: 'Предложить цену / отправить КП' }).click();
  const form = page.locator('form[data-op="offers"]');
  await form.locator('[name="delivery"]').fill('Тестовая доставка');
  await form.getByRole('button', { name: 'Сохранить предложение' }).click();
  await expect(page.locator('#err')).toContainText('Заполните количество и цену');

  await form.locator('[name="q0"]').fill('10');
  await form.locator('[name="p0"]').fill('5000');
  await form.getByRole('button', { name: 'Сохранить предложение' }).click();
  const quotesTab = page.locator('[data-act="tab"][data-id="quotes"]');
  await quotesTab.click();
  await expect(page.locator('main')).toContainText('Тестовая доставка');

  await page.reload();
  await quotesTab.click();
  await expect(page.locator('main')).toContainText('Тестовая доставка');

  const otherContext = await browser.newContext({ baseURL });
  try {
    const otherPage = await otherContext.newPage();
    await otherPage.goto('/demo/#lot/garden');
    await otherPage.locator('[data-act="tab"][data-id="quotes"]').click();
    await expect(otherPage.getByText('Предложений пока нет.')).toBeVisible();
  } finally {
    await otherContext.close();
  }
});

test('creates a demo request and keeps it after a reload', async ({ page }) => {
  await page.goto('/demo/#profile');
  await page.locator('[data-act="switch"][data-id="buyer"]').click();
  await expect(page.locator('[data-act="switch"][data-id="buyer"]')).toHaveClass(/primary/);

  await page.goto('/demo/#nursery/nursery');
  await page.getByRole('button', { name: 'Запросить поставку' }).first().click();
  const form = page.locator('form[data-op="lots"]');
  const plant = 'Тестовая закупка пихты';
  await form.locator('[name="name"]').fill(plant);
  await form.locator('[name="spec"]').fill('1 м, контейнер');
  await form.locator('[name="qty"]').fill('12');
  await form.locator('[name="city"]').fill('Астана');
  await form.locator('[name="date"]').fill('2099-01-01');
  await form.getByRole('button', { name: 'Опубликовать закупку' }).click();
  await expect(form).toBeHidden();

  await page.goto('/demo/#feed');
  await expect(page.locator('#results')).toContainText(plant);
  await page.reload();
  await expect(page.locator('#results')).toContainText(plant);
});

test('sends a local demo chat message and reloads its history', async ({ page }) => {
  await page.goto('/demo/#inbox');
  const thread = page.locator('main [data-act="chat"]').first();
  await thread.click();
  const composer = page.locator('form[data-op="message"]');
  const message = 'Тестовое сообщение покупателю';
  await composer.locator('[name="text"]').fill(message);
  await composer.getByRole('button', { name: 'Отправить', exact: true }).click();
  const history = page.locator('.bubblelist');
  await expect(history).toContainText(message);

  await page.reload();
  await thread.click();
  await expect(history).toContainText(message);
});
