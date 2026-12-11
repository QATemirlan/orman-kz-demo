import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { organizationHarness } from './organization-harness.js';

export async function quoteScenarios(t, databaseUrl, migrator, reader) {
  const { request, login } = organizationHarness(t, databaseUrl, '198.51.100.76');
  const buyer = await login('quote-buyer@dendro.test');
  const seller = await login('quote-seller@dendro.test');
  const other = await login('quote-other@dendro.test');

  async function createCompany(actor, bin, name) {
    const response = await request('POST', '/companies', { ...actor, payload: {
      bin, legalName: name, regionCode: 'DEMO-ALA', buyer: true, supplier: true,
    } });
    assert.equal(response.statusCode, 201);
    const { id } = response.json().company;
    await migrator.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [id]);
    return id;
  }
  const buyerId = await createCompany(buyer, '991240000073', 'Покупатель тестового КП');
  const supplierId = await createCompany(seller, '991240000083', 'Поставщик тестового КП');
  const otherId = await createCompany(other, '991240000093', 'Отдельный поставщик');
  const collection = company => '/companies/' + company + '/quotes';
  const buyerRequests = '/companies/' + buyerId + '/requests';
  const due = new Date(Date.now() + 7 * 86400000).toISOString();
  const deliveryBy = new Date(Date.now() + 3 * 86400000).toISOString();

  async function createRequest(allowPartial, publish = true) {
    const response = await request('POST', buyerRequests, { ...buyer, payload: {
      title: 'Тестовая смета', regionCode: 'DEMO-ALA', allowPartial, requiredBy: due,
      items: [
        { description: 'Синтетическая позиция 1', quantity: '4', unitCode: 'DEMO-PIECE' },
        { description: 'Синтетическая позиция 2', quantity: '2.5', unitCode: 'DEMO-METER' },
      ],
    } });
    assert.equal(response.statusCode, 201);
    const { id } = response.json();
    if (publish) await migrator.query(`
      INSERT INTO dendro.purchase_request_reviews (request_id,version,status,decided_by,decided_at,reason)
      VALUES ($1,1,'approved',$2,now(),'Тестовый сценарий')
    `, [id, other.id]);
    return id;
  }
  const requestId = await createRequest(true);
  const strictId = await createRequest(false);
  const privateId = await createRequest(true, false);
  const base = { requestId, requestVersion: 1, deliveryBy, deliveryKzt: '2.20', note: 'Привезём тестовую партию',
    lines: [{ line: 1, quantity: '2', priceKzt: '110.10' }] };
  const send = (company, actor, fields = {}) => request('POST', collection(company),
    { ...actor, payload: { ...base, idempotencyKey: randomUUID(), ...fields } });
  let quote;

  await t.test('rejects self-quotes, stale versions, invalid lines and incomplete full-coverage bids', async () => {
    assert.equal((await send(buyerId, buyer)).statusCode, 403);
    assert.equal((await send(supplierId, other)).statusCode, 404);
    assert.equal((await send(supplierId, seller, { requestVersion: 2 })).statusCode, 409);
    const hidden = await send(supplierId, seller, { requestId: privateId });
    const missing = await send(supplierId, seller, { requestId: randomUUID() });
    assert.equal(hidden.statusCode, 404);
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(hidden.json(), missing.json());
    assert.equal((await send(supplierId, seller, { requestId: strictId })).statusCode, 422);
    assert.equal((await send(supplierId, seller, { lines: [{ ...base.lines[0], quantity: '5' }] })).statusCode, 422);
    assert.equal((await send(supplierId, seller, { lines: [...base.lines, ...base.lines] })).statusCode, 422);
    assert.equal((await send(supplierId, seller, { deliveryBy: new Date(Date.now() + 8 * 86400000).toISOString() })).statusCode, 422);
  });

  await t.test('isolates commercial quotes, deduplicates retries and keeps historical totals', async () => {
    const idempotencyKey = randomUUID();
    const attempts = await Promise.all([send(supplierId, seller, { idempotencyKey }), send(supplierId, seller, { idempotencyKey })]);
    assert.deepEqual(attempts.map(result => result.statusCode).sort(), [200, 201]);
    quote = attempts[0].json().quote;
    assert.equal(attempts[1].json().quote.id, quote.id);
    assert.equal(quote.totalKzt, '222.40');
    assert.equal((await send(supplierId, seller, { idempotencyKey, note: 'Новые условия' })).statusCode, 409);
    assert.equal((await send(supplierId, seller)).statusCode, 409);
    const inbox = buyerRequests + '/' + requestId + '/quotes';
    assert.equal((await request('GET', inbox, buyer)).json().items[0].id, quote.id);
    assert.equal((await request('GET', inbox, other)).statusCode, 404);
    assert.equal((await request('GET', collection(otherId), other)).json().items.length, 0);
    assert.equal((await request('GET', collection(supplierId), seller)).json().items[0].id, quote.id);
    assert.equal((await request('POST', collection(otherId) + '/' + quote.id + '/withdraw', other)).statusCode, 404);
    assert.equal((await request('POST', collection(supplierId) + '/' + quote.id + '/withdraw', seller)).statusCode, 200);
    assert.ok((await request('GET', inbox, buyer)).json().items[0].withdrawnAt);
    await assert.rejects(reader.query("UPDATE dendro.quotes SET note = 'замена' WHERE id = $1", [quote.id]), { code: '42501' });
  });

  await t.test('serializes quote submission against closure of the referenced request', async () => {
    const results = await Promise.all([
      request('POST', '/requests/' + requestId + '/close', { ...buyer, payload: { version: 1 } }),
      send(otherId, other),
    ]);
    assert.equal(results[0].statusCode, 200);
    assert.ok([201, 409].includes(results[1].statusCode));
    assert.equal((await send(supplierId, seller)).statusCode, 409);
    assert.equal((await request('GET', '/requests/' + requestId)).statusCode, 404);
  });
}
