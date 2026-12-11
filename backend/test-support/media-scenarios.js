import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { organizationHarness } from './organization-harness.js';

const syntheticPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfkAAAAASUVORK5CYII=', 'base64');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const type = { 'content-type': 'application/octet-stream' };

export async function mediaScenarios(t, databaseUrl, migrator, reader) {
  const { request, login, adapter } = organizationHarness(t, databaseUrl, '198.51.100.72', { syntheticMedia: true });
  const owner = await login('media-owner@dendro.test');
  const member = await login('media-contributor@dendro.test');
  const outsider = await login('media-outsider@dendro.test');
  const response = await request('POST', '/companies', {
    ...owner,
    payload: { bin: '991240000033', legalName: 'Команда загрузок', regionCode: 'DEMO-ALA', buyer: true, supplier: true },
  });
  assert.equal(response.statusCode, 201);
  const { company } = response.json();
  const invitation = await request('POST', '/companies/' + company.id + '/invitations', {
    ...owner, payload: { email: 'media-contributor@dendro.test', role: 'supplier' },
  });
  assert.equal(invitation.statusCode, 201);
  const [{ token }] = adapter.takeMessages();
  assert.equal((await request('POST', '/company-invitations/accept', { ...member, payload: { token } })).statusCode, 200);

  const reserve = (actor, bytes = syntheticPng, fields = {}) => request('POST', '/uploads', {
    ...actor, payload: { companyId: company.id, mediaType: 'image/png', byteSize: bytes.length, sha256: digest(bytes), ...fields },
  });
  const complete = (id, actor, payload = syntheticPng) => request('POST', '/uploads/' + id + '/complete', { ...actor, headers: type, payload });

  await t.test('validates media metadata and upload scope', async () => {
    assert.equal((await reserve({})).statusCode, 401);
    assert.equal((await reserve(outsider)).statusCode, 404);
    assert.equal((await reserve({ ...member, site: null })).statusCode, 403);
    assert.equal((await reserve(member, syntheticPng, { mediaType: 'image/svg+xml' })).statusCode, 400);
    assert.equal((await reserve(member, syntheticPng, { byteSize: 4194305 })).statusCode, 400);
    const bad = Buffer.from('synthetic text');
    const created = await reserve(member, bad);
    assert.equal(created.statusCode, 201);
    assert.equal((await complete(created.json().object.id, member, bad)).statusCode, 422);
  });

  await t.test('quarantines matches, rejects wrong bytes and retries completion safely', async () => {
    const created = await reserve(member);
    assert.equal(created.statusCode, 201);
    const { id } = created.json().object;
    assert.equal((await request('GET', '/media/' + id, member)).statusCode, 404);
    assert.equal((await complete(id, outsider)).statusCode, 404);
    assert.equal((await complete(id, owner)).statusCode, 404);
    assert.equal((await complete(id, member, Buffer.alloc(syntheticPng.length))).statusCode, 422);
    assert.equal((await complete(id, member, Buffer.alloc(4194305))).statusCode, 413);
    const pair = await Promise.all([complete(id, member), complete(id, member)]);
    assert.deepEqual(pair.map(item => item.statusCode), [202, 202]);
    assert.deepEqual(pair[0].json(), { status: 'quarantined' });
    assert.equal((await request('GET', '/media/' + id, member)).statusCode, 404);
    assert.equal((await reader.query('SELECT media_id FROM dendro.ready_media_payloads WHERE media_id = $1', [id])).rowCount, 0);
    await assert.rejects(reader.query("UPDATE dendro.media_objects SET status = 'ready' WHERE id = $1", [id]), { code: '42501' });
    await assert.rejects(reader.query('SELECT bytes FROM dendro.media_payloads WHERE media_id = $1', [id]), { code: '42501' });

    await migrator.query("UPDATE dendro.media_objects SET status = 'ready' WHERE id = $1", [id]);
    const download = await request('GET', '/media/' + id, member);
    assert.equal(download.statusCode, 200);
    assert.deepEqual(download.rawPayload, syntheticPng);
    assert.equal(download.headers['content-type'], 'application/octet-stream');
    assert.equal(download.headers['content-disposition'], 'attachment; filename="dendro-file.png"');
    assert.equal(download.headers['x-content-type-options'], 'nosniff');
    assert.equal(download.headers['cache-control'], 'no-store');
    assert.equal((await request('GET', '/media/' + id, outsider)).statusCode, 404);

    assert.equal((await request('DELETE', '/companies/' + company.id + '/members/' + member.id, owner)).statusCode, 204);
    assert.equal((await request('GET', '/media/' + id, member)).statusCode, 404);
    assert.equal((await complete(id, member)).statusCode, 404);
  });
}
