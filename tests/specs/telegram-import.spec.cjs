const { randomBytes } = require('node:crypto');
const { createRequire } = require('node:module');
const { devices, expect, test } = require('@playwright/test');
const { startAccountPreview } = require('../support/account-preview.cjs');

test.describe('synthetic Telegram intake with manual moderation', () => {
  test.skip(!process.env.DENDRO_ACCOUNT_BROWSER_TEST, 'Requires isolated PostgreSQL CI');

  test('authenticates a webhook, orders revisions, and exposes them only to a moderator', async ({ browser }) => {
    const pg = createRequire(require.resolve('../../backend/package.json'))('pg');
    const { readLocalDatabaseUrl } = await import('../../backend/src/config.js');
    const { createToken, tokenDigest } = await import('../../backend/src/auth/crypto.js');
    const db = new pg.Client({ connectionString: readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_ci']).href });
    const channel = -1000000000011;
    const secret = randomBytes(24).toString('base64url');
    const preview = await startAccountPreview(4176, { secret, allowedChannels: new Set([String(channel)]) });
    const moderator = await browser.newContext({ ...devices['Pixel 7'], ignoreHTTPSErrors: true, baseURL: preview.origin });
    const guest = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: preview.origin });
    const base = { message_id: 13, chat: { id: channel, type: 'channel' }, date: 1797019000 };
    const revised = 'Синтетическое объявление Telegram · исправленная редакция';

    async function webhook(update, key = secret) {
      return fetch(preview.apiOrigin + '/api/v1/integrations/telegram/webhook', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': key },
        body: JSON.stringify(update),
      });
    }

    try {
      await db.connect();
      const edit = { update_id: 2908, edited_channel_post: { ...base, edit_date: base.date + 1, caption: revised } };
      expect((await webhook(edit, 'incorrect')).status).toBe(403);
      const hidden = { update_id: 2907, channel_post: { ...base, chat: { id: channel - 1, type: 'channel' }, text: 'Чужой источник' } };
      expect((await webhook(hidden)).status).toBe(204);
      expect((await webhook(edit)).status).toBe(204);
      expect((await webhook({ update_id: 2906, channel_post: { ...base, text: 'Предыдущая редакция' } })).status).toBe(204);
      expect((await webhook({ ...edit, edited_channel_post: { ...edit.edited_channel_post, caption: 'Повтор с другим телом' } })).status).toBe(204);
      const { rows: [counts] } = await db.query('SELECT count(*)::int AS rows FROM dendro.telegram_imports WHERE message_id = 13');
      expect(counts.rows).toBe(2);
      expect((await guest.request.get('/api/v1/admin/telegram-reviews')).status()).toBe(403);

      const { rows: [{ id }] } = await db.query('INSERT INTO dendro.auth_users (mfa_required) VALUES (true) RETURNING id');
      await db.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [id]);
      const token = createToken();
      await db.query(`
        INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
        VALUES ($1, $2, now() + interval '1 hour', 'mfa')
      `, [tokenDigest(token), id]);
      await moderator.addCookies([{ name: '__Host-dendro-session', value: token, url: preview.origin,
        secure: true, httpOnly: true, sameSite: 'Strict' }]);
      const page = await moderator.newPage();
      await page.goto('/?account=api#profile');
      const card = page.locator('[data-review-kind=telegram]');
      await expect(card).toHaveCount(1);
      await expect(card).toContainText(revised);
      await card.getByLabel('Причина решения').fill('Проверен синтетический источник');
      await card.getByRole('button', { name: 'Отметить просмотренным' }).click();
      await expect(card).toHaveCount(0);
      const result = await db.query('SELECT note FROM dendro.telegram_import_reviews WHERE actor_id = $1', [id]);
      expect(result.rows[0].note).toBe('Проверен синтетический источник');
    } finally {
      await Promise.all([moderator.close(), guest.close()]);
      await preview.close();
      await db.end();
    }
  });
});
