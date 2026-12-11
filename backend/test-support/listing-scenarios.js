import assert from 'node:assert/strict';
import { createToken, tokenDigest } from '../src/auth/crypto.js';
import { organizationHarness } from './organization-harness.js';

export async function listingScenarios(t, databaseUrl, migrator, reader) {
  const { request, login } = organizationHarness(t, databaseUrl, '198.51.100.74');
  const owner = await login('listing-owner@dendro.test');
  const outsider = await login('listing-outsider@dendro.test');
  const moderator = await login('listing-moderator@dendro.test');
  const created = await request('POST', '/companies', { ...owner, payload: {
    bin: '991240000053', legalName: 'Тестовый поставщик', regionCode: 'DEMO-ALA', buyer: true, supplier: true,
  } });
  assert.equal(created.statusCode, 201);
  const { id: companyId } = created.json().company;
  const companyListings = '/companies/' + companyId + '/listings';
  const { rows: [variant] } = await reader.query('SELECT id FROM dendro.public_plant_variants LIMIT 1');
  const details = { variantId: variant.id, regionCode: 'DEMO-ALA', quantity: '4', priceKzt: '1200.10',
    validUntil: new Date(Date.now() + 86400000).toISOString() };
  const token = createToken();
  await migrator.query('UPDATE dendro.auth_users SET mfa_required = true WHERE id = $1', [moderator.id]);
  await migrator.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [moderator.id]);
  await migrator.query(`
    INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
    VALUES ($1, $2, now() + interval '1 hour', 'mfa')
  `, [tokenDigest(token), moderator.id]);
  const admin = { cookie: '__Host-dendro-session=' + token };
  const create = (actor, payload = details) => request('POST', companyListings, { ...actor, payload });
  let listing;
  let path;
  const decision = (actor, version, value = 'approved') => request('POST', '/admin/listing-reviews/' + listing.id + '/decision',
    { ...actor, payload: { version, decision: value, reason: 'Синтетическая проверка' } });
  const act = (action, actor, version) => request('POST', path + '/' + action, { ...actor, payload: { version } });

  await t.test('validates supplier membership, quantity, price and private drafts', async () => {
    assert.equal((await create(owner)).statusCode, 409);
    await migrator.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [companyId]);
    assert.equal((await create(outsider)).statusCode, 404);
    assert.equal((await create(owner, { ...details, quantity: '1.5' })).statusCode, 422);
    assert.equal((await create(owner, { ...details, priceKzt: '0.00' })).statusCode, 422);
    assert.equal((await create(owner, { ...details, mediaId: '00000000-0000-4000-8000-000000000998' })).statusCode, 422);
    const draft = await create(owner);
    assert.equal(draft.statusCode, 201);
    listing = draft.json().listing;
    path = '/listings/' + listing.id;
    assert.equal(listing.version, 1);
    assert.equal((await request('GET', path)).statusCode, 404);
    assert.deepEqual((await request('GET', '/listings')).json().items, []);
    assert.equal((await request('GET', companyListings, outsider)).statusCode, 404);
    assert.equal((await request('GET', companyListings, owner)).json().items[0].status, 'draft');
  });

  await t.test('publishes only approved versions and archives public availability', async () => {
    assert.equal((await act('submit', owner, 1)).statusCode, 200);
    assert.equal((await decision(owner, 1)).statusCode, 403);
    assert.equal((await request('GET', '/admin/listing-reviews', admin)).json().items[0].id, listing.id);
    const pair = await Promise.all([decision(admin, 1), decision(admin, 1)]);
    assert.deepEqual(pair.map(response => response.statusCode).sort(), [200, 409]);
    assert.equal((await request('GET', path)).json().listing.priceKzt, '1200.10');
    const revision = { ...owner, payload: { ...details, priceKzt: '1250.00', version: 1 } };
    assert.equal((await request('PATCH', path, revision)).json().listing.version, 2);
    assert.equal((await request('PATCH', path, revision)).statusCode, 409);
    assert.equal((await request('GET', path)).json().listing.version, 1);
    assert.equal((await act('submit', owner, 2)).statusCode, 200);
    assert.equal((await decision(admin, 2, 'returned')).statusCode, 200);
    assert.equal((await request('GET', path)).json().listing.version, 1);
    assert.equal((await request('GET', companyListings, owner)).json().items[0].status, 'returned');
    assert.equal((await act('archive', outsider, 2)).statusCode, 404);
    assert.equal((await act('archive', owner, 2)).statusCode, 200);
    assert.equal((await request('GET', path)).statusCode, 404);
    assert.deepEqual((await request('GET', '/listings')).json().items, []);
    await assert.rejects(reader.query("UPDATE dendro.listing_reviews SET status = 'approved' WHERE listing_id = $1", [listing.id]), { code: '42501' });
  });
}
