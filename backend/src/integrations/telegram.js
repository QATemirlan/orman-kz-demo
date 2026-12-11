import { createHash, timingSafeEqual } from 'node:crypto';
import { bodySchema, readSession, uuidField } from '../auth/http.js';

const channelPattern = /^-[1-9][0-9]{0,15}$/;
const sha = value => createHash('sha256').update(value).digest();

export function readTelegramConfig(env) {
  const { TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_ALLOWED_CHANNELS: channels } = env;
  if (secret === undefined && channels === undefined) return null;
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret ?? '') || typeof channels !== 'string') {
    throw new Error('Telegram requires a webhook secret and an explicit channel allowlist');
  }
  const allowedChannels = new Set(channels.split(',').map(item => item.trim()));
  if (allowedChannels.size > 100 || [...allowedChannels].some(item => !channelPattern.test(item))) {
    throw new Error('Telegram channel identifiers must be valid and explicitly allowed');
  }
  return { secret, allowedChannels };
}

function normalizedUpdate(update, allowedChannels) {
  if (!update || typeof update !== 'object' || !Number.isSafeInteger(update.update_id) || update.update_id < 0) return null;
  const edited = Boolean(update.edited_channel_post);
  const message = update.edited_channel_post ?? update.channel_post;
  if (!message || message.chat?.type !== 'channel' || !Number.isSafeInteger(message.chat.id) ||
      !allowedChannels.has(String(message.chat.id)) || !Number.isSafeInteger(message.message_id) || message.message_id <= 0) return null;
  const timestamp = edited ? message.edit_date : message.date;
  const raw = message.text ?? message.caption;
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp >= 4102444800 ||
      typeof raw !== 'string' || raw.includes('\0')) return null;
  const text = raw.normalize('NFC').trim();
  if (!text || [...text].length > 4096) return null;
  return [update.update_id, String(message.chat.id), message.message_id, new Date(timestamp * 1000), edited, text];
}

export async function telegramWebhook(app, { pool, secret, allowedChannels }) {
  const expected = sha(secret);
  app.post('/integrations/telegram/webhook', {
    bodyLimit: 65536,
    onRequest: async (request, reply) => {
      const supplied = request.headers['x-telegram-bot-api-secret-token'];
      if (typeof supplied !== 'string' || supplied.length > 256 || !timingSafeEqual(sha(supplied), expected)) {
        return reply.code(403).send({ error: 'forbidden' });
      }
    },
  }, async (request, reply) => {
    const update = normalizedUpdate(request.body, allowedChannels);
    if (!update) return reply.code(204).send();
    try {
      await pool.query(`
        INSERT INTO dendro.telegram_imports (update_id, channel_id, message_id, source_at, edited, body)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (update_id) DO NOTHING
      `, update);
      return reply.code(204).send();
    } catch (error) {
      request.log.error({ code: error.code }, 'Could not record Telegram update');
      return reply.code(503).send({ error: 'unavailable' });
    }
  });
}

export function registerTelegramModeration(app, { pool }) {
  app.get('/admin/telegram-reviews', async (request, reply) => {
    const { rows: [result] } = await pool.query(`
      SELECT actor.id, ARRAY(
        SELECT jsonb_build_object('id', q.id, 'channelId', q.channel_id, 'messageId', q.message_id::text,
          'sourceAt', q.source_at, 'edited', q.edited, 'body', q.body)
        FROM dendro.telegram_review_queue q WHERE actor.id IS NOT NULL
        ORDER BY q.source_at, q.id LIMIT 25
      ) AS queue FROM dendro.moderator_for($1) AS actor(id)
    `, [readSession(request.headers.cookie)]);
    return result.id ? { items: result.queue } : reply.code(403).send({ error: 'forbidden' });
  });

  app.post('/admin/telegram-reviews/:id/decision', { schema: {
    params: { type: 'object', required: ['id'], properties: { id: uuidField } },
    ...bodySchema({ note: { type: 'string', minLength: 1, maxLength: 500 } }),
  } }, async (request, reply) => {
    const { rows: [{ result }] } = await pool.query('SELECT dendro.review_telegram_import($1,$2,$3) AS result',
      [request.params.id, readSession(request.headers.cookie), request.body.note]);
    if (result === 'reviewed') return { status: result };
    const statuses = { forbidden: 403, invalid_request: 400, review_conflict: 409 };
    return reply.code(statuses[result]).send({ error: result });
  });
}
