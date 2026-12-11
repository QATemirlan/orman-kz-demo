import assert from 'node:assert/strict';
import pg from 'pg';
import { organizationHarness } from './organization-harness.js';

export async function companyAccessScenarios(t, databaseUrl, migrator, reader) {
  const { request, login, adapter } = organizationHarness(t, databaseUrl, '198.51.100.71');
  const owner = await login('team-owner@dendro.test');
  const buyer = await login('team-buyer@dendro.test');
  const seller = await login('team-seller@dendro.test');
  const secondOwner = await login('second-owner@dendro.test');
  const outsider = await login('unrelated-team@dendro.test');
  const created = await request('POST', '/companies', {
    ...owner,
    payload: { bin: '991240000013', legalName: 'Синтетическая команда', regionCode: 'DEMO-ALA', buyer: true, supplier: true },
  });
  assert.equal(created.statusCode, 201);
  const { company } = created.json();
  const path = '/companies/' + company.id;
  const invite = (email, role, actor = owner) => request('POST', path + '/invitations', { ...actor, payload: { email, role } });
  const accept = (actor, token) => request('POST', '/company-invitations/accept', { ...actor, payload: { token } });
  const memberPath = user => path + '/members/' + user.id;

  async function issue(email, role) {
    const response = await invite(email, role);
    assert.equal(response.statusCode, 201);
    const [{ token, purpose }] = adapter.takeMessages();
    assert.equal(purpose, 'company_invitation');
    assert.ok(!response.body.includes(token));
    return { token, ...response.json().invitation };
  }

  await t.test('a separate company owner has no access to another tenant', async () => {
    const own = await request('POST', '/companies', {
      ...outsider,
      payload: { bin: '991240000023', legalName: 'Отдельная команда', regionCode: 'DEMO-ALA', buyer: true, supplier: true },
    });
    assert.equal(own.statusCode, 201);
    assert.deepEqual((await request('GET', '/companies', outsider)).json(), { companies: [own.json().company] });
    assert.equal((await request('GET', path + '/members', outsider)).statusCode, 404);
    assert.equal((await request('PATCH', memberPath(owner), { ...outsider, payload: { role: 'buyer' } })).statusCode, 404);
    assert.equal((await request('DELETE', memberPath(owner), outsider)).statusCode, 404);
    assert.equal((await invite('team-owner@dendro.test', 'owner', outsider)).statusCode, 404);
    assert.deepEqual(adapter.takeMessages(), []);
  });

  await t.test('binds invitations to a verified address and consumes them once even under concurrency', async () => {
    assert.equal((await invite('team-buyer@dendro.test', 'buyer', outsider)).statusCode, 404);
    const buyerInvite = await issue('team-buyer@dendro.test', 'buyer');
    assert.equal((await accept(seller, buyerInvite.token)).statusCode, 400);
    const concurrent = await Promise.all([accept(buyer, buyerInvite.token), accept(buyer, buyerInvite.token)]);
    assert.deepEqual(concurrent.map(response => response.statusCode).sort(), [200, 400]);
    assert.deepEqual(concurrent.find(response => response.statusCode === 200).json(), { companyId: company.id, role: 'buyer' });
    const sellerInvite = await issue('team-seller@dendro.test', 'supplier');
    assert.equal((await accept(seller, sellerInvite.token)).statusCode, 200);
    assert.deepEqual((await request('GET', path, seller)).json().company.role, 'supplier');
    assert.equal((await request('GET', path + '/members', seller)).statusCode, 403);
    assert.equal((await request('GET', path + '/members', outsider)).statusCode, 404);
  });

  await t.test('enforces role boundaries and does not overwrite membership on reinvitation', async () => {
    const replacement = await issue('team-buyer@dendro.test', 'owner');
    assert.equal((await accept(buyer, replacement.token)).json().role, 'buyer');
    assert.equal((await request('PATCH', memberPath(buyer), { ...buyer, payload: { role: 'owner' } })).statusCode, 403);
    assert.equal((await request('PATCH', memberPath(buyer), { ...owner, payload: { role: 'invalid_role' } })).statusCode, 400);
    assert.equal((await request('PATCH', memberPath(buyer), { ...owner, payload: { role: 'manager' } })).statusCode, 200);
    assert.equal((await request('GET', path + '/members', buyer)).json().members.length, 3);
    assert.equal((await invite('second-owner@dendro.test', 'owner', buyer)).statusCode, 403);
    assert.equal((await request('PATCH', path, { ...buyer, payload: { legalName: 'Черновик команды' } })).statusCode, 200);
    const denied = await request('PATCH', path, { ...seller, payload: { legalName: 'Чужое изменение' } });
    assert.equal(denied.statusCode, 403);
  });

  await t.test('rejects expired, replaced and manually revoked invitations', async () => {
    const email = 'unrelated-team@dendro.test';
    const old = await issue(email, 'buyer');
    await migrator.query(`
      UPDATE dendro.company_invitations SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day'
      WHERE id = $1
    `, [old.id]);
    assert.equal((await accept(outsider, old.token)).statusCode, 400);
    const pending = await issue(email, 'buyer');
    const replacement = await issue(email, 'buyer');
    assert.equal((await accept(outsider, pending.token)).statusCode, 400);
    assert.equal((await request('DELETE', path + '/invitations/' + replacement.id, owner)).statusCode, 204);
    assert.equal((await accept(outsider, replacement.token)).statusCode, 400);
  });

  await t.test('retains the last owner and serializes competing demotions', async () => {
    assert.equal((await request('DELETE', memberPath(owner), owner)).statusCode, 409);
    const invitation = await issue('second-owner@dendro.test', 'owner');
    assert.equal((await accept(secondOwner, invitation.token)).statusCode, 200);
    const pending = await issue('unrelated-team@dendro.test', 'buyer');
    const results = await Promise.all([
      request('PATCH', memberPath(secondOwner), { ...owner, payload: { role: 'manager' } }),
      request('PATCH', memberPath(owner), { ...secondOwner, payload: { role: 'manager' } }),
    ]);
    assert.deepEqual(results.map(response => response.statusCode).sort(), [200, 403]);
    const remaining = results[0].statusCode === 200 ? owner : secondOwner;
    const owners = await reader.query("SELECT user_id FROM dendro.company_members WHERE company_id = $1 AND role = 'owner'", [company.id]);
    assert.deepEqual(owners.rows, [{ user_id: remaining.id }]);
    await assert.rejects(reader.query('DELETE FROM dendro.company_members WHERE company_id = $1 AND user_id = $2',
      [company.id, remaining.id]), { code: '23514', constraint: 'company_has_owner' });
    if (remaining.id !== owner.id) {
      assert.equal((await accept(outsider, pending.token)).statusCode, 400);
    }
    assert.equal((await request('DELETE', memberPath(seller), remaining)).statusCode, 204);
    assert.equal((await request('GET', path, seller)).statusCode, 404);
    const audit = await migrator.query('SELECT DISTINCT action FROM dendro.company_audit WHERE company_id = $1', [company.id]);
    assert.deepEqual(audit.rows.map(row => row.action).sort(), [
      'invite_accepted', 'invite_revoked', 'invited', 'member_removed', 'role_changed',
    ]);
    await assert.rejects(reader.query('SELECT * FROM dendro.company_audit'), { code: '42501' });
  });

  await t.test('ownership is consistent across repeatable-read transactions', async () => {
    const other = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
    await other.connect();
    try {
      await migrator.query("UPDATE dendro.company_members SET role = 'owner' WHERE company_id = $1 AND user_id IN ($2, $3)",
        [company.id, owner.id, secondOwner.id]);
      await other.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const previous = await other.query("SELECT user_id FROM dendro.company_members WHERE company_id = $1 AND role = 'owner'", [company.id]);
      assert.equal(previous.rowCount, 2);
      const demotion = "UPDATE dendro.company_members SET role = 'manager' WHERE company_id = $1 AND user_id = $2";
      await reader.query(demotion, [company.id, owner.id]);
      await assert.rejects(other.query(demotion, [company.id, secondOwner.id]), { code: '40001' });
      await other.query('ROLLBACK');
      const current = await reader.query("SELECT user_id FROM dendro.company_members WHERE company_id = $1 AND role = 'owner'", [company.id]);
      assert.deepEqual(current.rows, [{ user_id: secondOwner.id }]);
    } finally {
      await other.end();
    }
  });
}
