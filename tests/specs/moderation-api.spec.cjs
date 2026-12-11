const { createRequire } = require('node:module');
const { devices, expect, test } = require('@playwright/test');
const { startAccountPreview } = require('../support/account-preview.cjs');

test.describe('manual approval from two moderator browsers', () => {
  test.skip(!process.env.DENDRO_ACCOUNT_BROWSER_TEST, 'Requires isolated PostgreSQL CI');

  test('excludes the company owner and resolves simultaneous review attempts', async ({ browser }) => {
    const pg = createRequire(require.resolve('../../backend/package.json'))('pg');
    const { readLocalDatabaseUrl } = await import('../../backend/src/config.js');
    const { createToken, tokenDigest } = await import('../../backend/src/auth/crypto.js');
    const db = new pg.Client({ connectionString: readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_ci']).href });
    const preview = await startAccountPreview();
    const first = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const second = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const owner = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const companyName = 'Компания для двух браузеров';
    const path = '/?account=api#profile';

    async function session(context, moderator) {
      const { rows: [{ id }] } = await db.query('INSERT INTO dendro.auth_users (mfa_required) VALUES ($1) RETURNING id', [moderator]);
      if (moderator) await db.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [id]);
      const token = createToken();
      await db.query(`
        INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
        VALUES ($1, $2, now() + interval '1 hour', $3)
      `, [tokenDigest(token), id, moderator ? 'mfa' : 'password']);
      await context.addCookies([{ name: '__Host-dendro-session', value: token, url: preview.origin,
        secure: true, httpOnly: true, sameSite: 'Strict' }]);
      return id;
    }

    try {
      await db.connect();
      const firstId = await session(first, true);
      const secondId = await session(second, true);
      const ownerId = await session(owner, false);
      const { rows: [company] } = await db.query(`
        INSERT INTO dendro.companies (bin, legal_name, region_code, buyer, supplier)
        VALUES ('991240000162', $1, 'DEMO-ALA', true, true) RETURNING id
      `, [companyName]);
      await db.query("INSERT INTO dendro.company_members (company_id, user_id, role) VALUES ($1,$2,'owner')",
        [company.id, ownerId]);
      const { rows: [review] } = await db.query('INSERT INTO dendro.company_reviews (company_id, submitted_by) VALUES ($1,$2) RETURNING id',
        [company.id, ownerId]);

      const [a, b, user] = await Promise.all([first.newPage(), second.newPage(), owner.newPage()]);
      await Promise.all([a.goto(path), b.goto(path), user.goto(path)]);
      const aCard = a.locator('[data-review-kind=company]').filter({ hasText: companyName });
      const bCard = b.locator('[data-review-kind=company]').filter({ hasText: companyName });
      await expect(aCard).toBeVisible();
      await expect(bCard).toBeVisible();
      await expect(user.getByText('Вы вошли в аккаунт.')).toBeVisible();
      await expect(user.locator('[data-moderation]')).toBeHidden();
      expect((await owner.request.get('/api/v1/admin/company-reviews')).status()).toBe(403);

      await aCard.getByLabel('Причина решения').fill('Подтверждено в браузерной проверке');
      await bCard.getByLabel('Причина решения').fill('Конкурирующая проверка');
      await Promise.all([
        aCard.getByRole('button', { name: 'Одобрить' }).click(),
        bCard.getByRole('button', { name: 'Одобрить' }).click(),
      ]);
      const aStatus = a.locator('[data-moderation]').getByRole('status');
      const bStatus = b.locator('[data-moderation]').getByRole('status');
      await expect(aStatus).toHaveText(/Решение сохранено|Эта версия уже рассмотрена/);
      await expect(bStatus).toHaveText(/Решение сохранено|Эта версия уже рассмотрена/);
      expect([await aStatus.innerText(), await bStatus.innerText()].sort()).toEqual(
        ['Решение сохранено.', 'Эта версия уже рассмотрена или изменилась.'].sort());

      const { rows: [saved] } = await db.query('SELECT status, decided_by FROM dendro.company_reviews WHERE id = $1', [review.id]);
      expect(saved.status).toBe('approved');
      expect([firstId, secondId]).toContain(saved.decided_by);
      await user.reload();
      await expect(user.locator('[data-company-current]')).toContainText('Подтверждена');
    } finally {
      await Promise.all([first.close(), second.close(), owner.close()]);
      await preview.close();
      await db.end();
    }
  });
});
