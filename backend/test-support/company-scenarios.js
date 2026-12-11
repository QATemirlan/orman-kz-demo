import assert from 'node:assert/strict';
import { organizationHarness } from './organization-harness.js';

const example = {
  bin: '991240000003',
  legalName: 'Тестовая компания',
  regionCode: 'DEMO-ALA',
  buyer: true,
  supplier: true,
};

export async function companyScenarios(t, databaseUrl, migrator, reader) {
  const { request, login } = organizationHarness(t, databaseUrl, '198.51.100.70');
  const owner = await login('company-owner@dendro.test');
  const outsider = await login('company-outsider@dendro.test');
  const create = payload => request('POST', '/companies', { cookie: owner.cookie, payload });
  let subject;

  await t.test('creates a private draft company with both capabilities and one owner', async () => {
    assert.equal((await request('POST', '/companies', { payload: example })).statusCode, 401);
    assert.equal((await create({ ...example, bin: '991240000000' })).statusCode, 400);
    assert.equal((await create({ ...example, legalName: '   ' })).statusCode, 400);
    assert.equal((await create({ ...example, buyer: false, supplier: false })).statusCode, 400);
    assert.equal((await create({ ...example, regionCode: 'DEMO-UNKNOWN' })).statusCode, 400);
    const response = await create(example);
    assert.equal(response.statusCode, 201);
    subject = response.json().company;
    assert.deepEqual(subject, { id: subject.id, ...example, role: 'owner', status: 'draft' });
    assert.equal((await create(example)).statusCode, 409);
    const entries = await migrator.query('SELECT user_id, role FROM dendro.company_members WHERE company_id = $1', [subject.id]);
    assert.deepEqual(entries.rows, [{ user_id: owner.id, role: 'owner' }]);
    assert.equal((await migrator.query('SELECT count(*)::int AS count FROM dendro.companies WHERE bin = $1', [example.bin])).rows[0].count, 1);
  });

  await t.test('isolates tenants and changes only a permitted draft profile', async () => {
    const path = '/companies/' + subject.id;
    assert.deepEqual((await request('GET', '/companies', outsider)).json(), { companies: [] });
    assert.equal((await request('GET', path, outsider)).statusCode, 404);
    assert.equal((await request('PATCH', path, { ...outsider, payload: { supplier: false } })).statusCode, 404);
    assert.equal((await request('PATCH', path, { ...owner, site: null, payload: { supplier: false } })).statusCode, 403);
    assert.equal((await request('PATCH', path, { ...owner, payload: { bin: '991240000013' } })).statusCode, 400);
    assert.equal((await request('PATCH', path, { ...owner, payload: { buyer: false, supplier: false } })).statusCode, 400);
    const updated = await request('PATCH', path, { ...owner, payload: { buyer: false, legalName: '  Новое имя  ' } });
    assert.equal(updated.statusCode, 200);
    assert.deepEqual(updated.json().company, { ...subject, buyer: false, legalName: 'Новое имя' });
    await assert.rejects(reader.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [subject.id]), { code: '42501' });
    await migrator.query("UPDATE dendro.companies SET status = 'verified' WHERE id = $1", [subject.id]);
    assert.equal((await request('PATCH', path, { ...owner, payload: { legalName: 'Обход проверки' } })).statusCode, 409);
  });
}
