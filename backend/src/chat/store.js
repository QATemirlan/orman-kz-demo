import { withTransaction } from '../database.js';

const parties = `
  JOIN dendro.purchase_requests r ON r.id = q.request_id
  JOIN dendro.companies buyer ON buyer.id = r.company_id AND buyer.status = 'verified'
  JOIN dendro.companies supplier ON supplier.id = q.company_id AND supplier.status = 'verified'
  JOIN dendro.company_members m ON m.company_id = $2 AND m.user_id = $3
    AND ((buyer.id = m.company_id AND buyer.buyer AND m.role IN ('owner', 'manager', 'buyer'))
      OR (supplier.id = m.company_id AND supplier.supplier AND m.role IN ('owner', 'manager', 'supplier')))
`;
const publicMessage = `c.sequence, c.company_id AS "companyId", c.author_id AS "authorId",
  c.client_id AS "clientId", c.body AS text, c.created_at AS "sentAt"`;

export async function chatAccess(db, id, company, actor) {
  const { rows: [thread] } = await db.query(`
    SELECT t.id, q.id AS "quoteId", q.request_id AS "requestId"
    FROM dendro.conversations t JOIN dendro.quotes q ON q.id = t.quote_id
    ${parties}
    WHERE t.id = $1
  `, [id, company, actor]);
  return thread;
}

export function openConversation(pool, quote, company, actor) {
  return withTransaction(pool, async db => {
    await db.query('SELECT id FROM dendro.companies WHERE id = $1 FOR UPDATE', [company]);
    const { rowCount } = await db.query(`
      SELECT q.id FROM dendro.quotes q ${parties} WHERE q.id = $1
    `, [quote, company, actor]);
    if (!rowCount) return null;
    await db.query('INSERT INTO dendro.conversations (quote_id) VALUES ($1) ON CONFLICT (quote_id) DO NOTHING', [quote]);
    const { rows: [thread] } = await db.query('SELECT id FROM dendro.conversations WHERE quote_id = $1', [quote]);
    return thread;
  });
}

export async function listConversations(pool, company, actor, cursor) {
  const { rows: [result] } = await pool.query(`
    SELECT EXISTS (SELECT 1 FROM dendro.company_members WHERE company_id = $2 AND user_id = $3) AS member,
      ARRAY(SELECT jsonb_build_object('id', t.id, 'quoteId', q.id, 'requestId', q.request_id,
        'title', v.title, 'counterparty', CASE WHEN buyer.id = $2 THEN supplier.legal_name ELSE buyer.legal_name END)
      FROM dendro.conversations t JOIN dendro.quotes q ON q.id = t.quote_id
      ${parties}
      JOIN dendro.purchase_request_versions v ON v.request_id = q.request_id AND v.version = q.request_version
      WHERE ($1::uuid IS NULL OR t.id > $1)
      ORDER BY t.id LIMIT 26) AS items
  `, [cursor, company, actor]);
  if (!result.member) return null;
  const items = result.items.slice(0, 25);
  return { items, nextCursor: result.items.length > 25 ? items.at(-1).id : null };
}

export async function readMessages(pool, id, company, actor, after) {
  const { rows: [thread] } = await pool.query(`
    SELECT t.id, ARRAY(SELECT row_to_json(entry) FROM (
      SELECT ${publicMessage} FROM dendro.chat_messages c WHERE c.conversation_id = t.id AND c.sequence > $4
      ORDER BY c.sequence LIMIT 51
    ) AS entry) AS items
    FROM dendro.conversations t JOIN dendro.quotes q ON q.id = t.quote_id
    ${parties}
    WHERE t.id = $1
  `, [id, company, actor, after]);
  if (!thread) return null;
  const items = thread.items.slice(0, 50);
  return { items, nextCursor: thread.items.length > 50 ? items.at(-1).sequence : null };
}

export function appendMessage(pool, id, company, actor, { clientId, text }) {
  return withTransaction(pool, async db => {
    await db.query('SELECT id FROM dendro.companies WHERE id = $1 FOR UPDATE', [company]);
    if (!await chatAccess(db, id, company, actor)) return { error: 'not_found' };
    const conversation = await db.query('SELECT id FROM dendro.conversations WHERE id = $1 FOR UPDATE', [id]);
    if (!conversation.rowCount) return { error: 'not_found' };
    const { rows: [existing] } = await db.query(`
      SELECT ${publicMessage} FROM dendro.chat_messages c WHERE c.conversation_id = $1 AND c.author_id = $2 AND c.client_id = $3
    `, [id, actor, clientId]);
    if (existing) {
      return existing.text === text && existing.companyId === company ? { message: existing, replay: true } : { error: 'message_conflict' };
    }
    const { rows: [{ last_sequence }] } = await db.query(`
      UPDATE dendro.conversations SET last_sequence = last_sequence + 1 WHERE id = $1 RETURNING last_sequence
    `, [id]);
    const { rows: [message] } = await db.query(`
      INSERT INTO dendro.chat_messages AS c (conversation_id, company_id, author_id, client_id, body, sequence)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${publicMessage}
    `, [id, company, actor, clientId, text, last_sequence]);
    return { message };
  });
}
