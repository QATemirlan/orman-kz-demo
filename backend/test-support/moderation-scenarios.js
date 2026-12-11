import assert from 'node:assert/strict';
import { createToken, tokenDigest } from '../src/auth/crypto.js';
import { organizationHarness } from './organization-harness.js';

export async function moderationScenarios(t, databaseUrl, migrator, reader) {
  const { request, login } = organizationHarness(t, databaseUrl, '198.51.100.73');
  const owner = await login('review-owner@dendro.test');
  const first = await login('moderator-first@dendro.test');
  const second = await login('moderator-second@dendro.test');
  const queuePath = '/admin/company-reviews';
  const created = await request('POST', '/companies', { ...owner, payload: {
    bin: '991240000043', legalName: 'Компания для ревью', regionCode: 'DEMO-ALA', buyer: true, supplier: true,
  } });
  assert.equal(created.statusCode, 201);
  const companyPath = '/companies/' + created.json().company.id;
  const reviewPath = companyPath + '/review';

  async function elevated(user) {
    await migrator.query('UPDATE dendro.auth_users SET mfa_required = true WHERE id = $1', [user.id]);
    await migrator.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [user.id]);
    const token = createToken();
    await migrator.query(`
      INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
      VALUES ($1, $2, now() + interval '1 hour', 'mfa')
    `, [tokenDigest(token), user.id]);
    return { cookie: '__Host-dendro-session=' + token, token };
  }
  const admin = await elevated(first);
  const otherAdmin = await elevated(second);
  const decide = (review, actor, decision, reason = 'Синтетическое решение') => request('POST',
    queuePath + '/' + review.id + '/decision', { ...actor, payload: { decision, reason } });

  await t.test('requires an active MFA moderator and returns a frozen review with rationale', async () => {
    assert.equal((await request('GET', queuePath, first)).statusCode, 403);
    assert.equal((await request('POST', reviewPath, first)).statusCode, 401);
    assert.equal((await request('GET', queuePath, owner)).statusCode, 403);
    await assert.rejects(reader.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [owner.id]), { code: '42501' });
    const submitted = await request('POST', reviewPath, owner);
    assert.equal(submitted.statusCode, 201);
    const { review } = submitted.json();
    assert.equal((await request('POST', reviewPath, owner)).statusCode, 409);
    assert.equal((await request('PATCH', companyPath, { ...owner, payload: { legalName: 'В процессе' } })).statusCode, 409);
    assert.equal((await request('GET', queuePath, admin)).json().items[0].profile.legalName, 'Компания для ревью');
    assert.equal((await decide(review, owner, 'approved')).statusCode, 403);
    assert.equal((await decide(review, { ...admin, site: null }, 'approved')).statusCode, 403);
    assert.equal((await decide(review, admin, 'returned', '   ')).statusCode, 400);
    assert.equal((await decide(review, admin, 'returned')).statusCode, 200);
    assert.equal((await request('GET', reviewPath, owner)).json().review.reason, 'Синтетическое решение');
    assert.equal((await request('PATCH', companyPath, { ...owner, payload: { legalName: 'Исправленная компания' } })).statusCode, 200);
  });

  await t.test('serializes decisions, blocks self-review and honors revocation', async () => {
    const submitted = await request('POST', reviewPath, owner);
    assert.equal(submitted.statusCode, 201);
    const { review } = submitted.json();
    const self = await elevated(owner);
    assert.deepEqual((await request('GET', queuePath, self)).json().items, []);
    assert.equal((await decide(review, self, 'approved')).statusCode, 403);
    const attempts = await Promise.all([decide(review, admin, 'approved'), decide(review, otherAdmin, 'approved')]);
    assert.deepEqual(attempts.map(result => result.statusCode).sort(), [200, 409]);
    assert.equal((await request('GET', companyPath, self)).json().company.status, 'verified');
    const audit = await migrator.query('SELECT status, decided_by, reason FROM dendro.company_reviews WHERE id = $1', [review.id]);
    assert.equal(audit.rows[0].status, 'approved');
    assert.ok([first.id, second.id].includes(audit.rows[0].decided_by));
    assert.equal(audit.rows[0].reason, 'Синтетическое решение');
    await migrator.query('UPDATE dendro.platform_moderators SET revoked_at = now() WHERE user_id = $1', [first.id]);
    assert.equal((await request('GET', queuePath, admin)).statusCode, 403);
    await migrator.query('UPDATE dendro.auth_sessions SET revoked_at = now() WHERE token_hash = $1', [tokenDigest(otherAdmin.token)]);
    assert.equal((await request('GET', queuePath, otherAdmin)).statusCode, 403);
  });
}
