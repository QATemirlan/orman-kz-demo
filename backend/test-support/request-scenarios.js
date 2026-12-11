import assert from 'node:assert/strict';
import { createToken, tokenDigest } from '../src/auth/crypto.js';
import { organizationHarness } from './organization-harness.js';

export async function requestScenarios(t, databaseUrl, migrator, reader) {
  const { request, login } = organizationHarness(t, databaseUrl, '198.51.100.75');
  const owner = await login('request-owner@dendro.test');
  const outsider = await login('request-outsider@dendro.test');
  const moderator = await login('request-moderator@dendro.test');
  const created = await request('POST', '/companies', { ...owner, payload: {
    bin: '991240000063', legalName: 'Тестовый покупатель', regionCode: 'DEMO-ALA', buyer: true, supplier: true,
  } });
  assert.equal(created.statusCode, 201);
  const company = created.json().company;
  const collection = '/companies/' + company.id + '/requests';
  const { rows: [variant] } = await reader.query('SELECT id FROM dendro.public_plant_variants LIMIT 1');
  const draft = { title: 'Синтетическая заявка', regionCode: 'DEMO-ALA', allowPartial: true,
    requiredBy: new Date(Date.now() + 86400000).toISOString(),
    items: [
      { variantId: variant.id, quantity: '4', unitCode: 'DEMO-PIECE' },
      { description: 'Синтетическая партия', quantity: '2.5', unitCode: 'DEMO-METER' },
    ] };
  const token = createToken();
  await migrator.query('UPDATE dendro.auth_users SET mfa_required = true WHERE id = $1', [moderator.id]);
  await migrator.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [moderator.id]);
  await migrator.query(`
    INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
    VALUES ($1, $2, now() + interval '1 hour', 'mfa')
  `, [tokenDigest(token), moderator.id]);
  const admin = { cookie: '__Host-dendro-session=' + token };
  const post = (path, actor, payload) => request('POST', path, { ...actor, payload });
  let id;
  let path;

  await t.test('stores private multiline drafts with validated units and quantities', async () => {
    assert.equal((await post(collection, owner, draft)).statusCode, 409);
    await migrator.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [company.id]);
    assert.equal((await post(collection, outsider, draft)).statusCode, 404);
    assert.equal((await post(collection, owner, { ...draft, items: [] })).statusCode, 400);
    assert.equal((await post(collection, owner, { ...draft, items: [{ ...draft.items[0], description: 'Дубль' }] })).statusCode, 400);
    assert.equal((await post(collection, owner, { ...draft, items: [{ ...draft.items[0], quantity: '2.5' }] })).statusCode, 422);
    assert.equal((await post(collection, owner, { ...draft, regionCode: 'DEMO-NONE' })).statusCode, 422);

    const response = await post(collection, owner, draft);
    assert.equal(response.statusCode, 201);
    id = response.json().id;
    path = '/requests/' + id;
    assert.equal((await request('GET', path)).statusCode, 404);
    assert.equal((await request('GET', collection, outsider)).statusCode, 404);
    assert.equal((await request('GET', collection, owner)).json().items[0].items.length, 2);
  });

  await t.test('publishes moderated versions, rejects a stale edit and hides a closed request', async () => {
    const decision = '/admin/request-reviews/' + id + '/decision';
    const review = { version: 1, decision: 'approved', reason: 'Синтетическая проверка' };
    assert.equal((await post(path + '/submit', owner, { version: 1 })).statusCode, 200);
    assert.equal((await post(decision, owner, review)).statusCode, 403);
    assert.equal((await request('GET', '/admin/request-reviews', admin)).json().items[0].items.length, 2);
    assert.equal((await post(decision, admin, review)).statusCode, 200);
    assert.equal((await post(decision, admin, review)).statusCode, 409);
    const published = (await request('GET', path, owner)).json().request;
    assert.equal(published.items.length, 2);
    assert.equal(published.items[1].quantity, '2.500000');
    assert.equal((await request('GET', '/requests?regionCode=DEMO-ALA')).json().items[0].id, id);
    const anonymous = (await request('GET', path)).json().request;
    assert.deepEqual(Object.keys(anonymous).sort(), ['categoryCodes', 'id', 'regionCode', 'requiredBy', 'title']);
    assert.deepEqual(anonymous.categoryCodes, ['DEMO-CONIFERS']);
    assert.deepEqual((await request('GET', path, outsider)).json().request, anonymous);
    assert.deepEqual((await request('GET', '/requests?regionCode=DEMO-ALA')).json().items[0], anonymous);
    const provider = await post('/companies', outsider, {
      bin: '991240000172', legalName: 'Тестовый поставщик сметы', regionCode: 'DEMO-ALA', buyer: false, supplier: true,
    });
    assert.equal(provider.statusCode, 201);
    assert.deepEqual((await request('GET', path, outsider)).json().request, anonymous);
    await migrator.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [provider.json().company.id]);
    assert.deepEqual((await request('GET', path, outsider)).json().request.items, published.items);
    const signedIn = await request('GET', '/requests?regionCode=DEMO-ALA', outsider);
    assert.equal(signedIn.json().items[0].version, 1);
    assert.equal(signedIn.headers['cache-control'], 'no-store');
    const edit = { ...owner, payload: { ...draft, version: 1, title: 'Новая версия' } };
    assert.equal((await request('PATCH', path, edit)).json().version, 2);
    assert.equal((await request('PATCH', path, edit)).statusCode, 409);
    assert.equal((await request('GET', path, owner)).json().request.version, 1);
    assert.equal((await post(path + '/close', outsider, { version: 2 })).statusCode, 404);
    assert.equal((await post(path + '/close', owner, { version: 2 })).statusCode, 200);
    assert.equal((await request('GET', path)).statusCode, 404);
    await assert.rejects(reader.query("UPDATE dendro.purchase_request_reviews SET status = 'approved' WHERE request_id = $1", [id]), { code: '42501' });
  });
}
