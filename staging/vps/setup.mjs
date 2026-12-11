import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createToken, hashPassword, tokenDigest } from '../../backend/src/auth/crypto.js';
import { migrate } from '../../backend/src/migrations.js';
import { isolatedDatabaseUrl } from './connection.mjs';

const pg = createRequire(new URL('../../backend/package.json', import.meta.url))('pg');
const exec = promisify(execFile);
const database = isolatedDatabaseUrl('migrator');
const operatorState = '/run/stage/fixtures';
const credentials = operatorState + '/accounts.json';
const operatorFile = operatorState + '/qa-admin-state.json';
const staffId = '00000000-0000-4000-8000-000000000130';
const accounts = [
  { role: 'buyer', id: '00000000-0000-4000-8000-000000000131', company: '00000000-0000-4000-8000-000000000141',
    bin: '991240000182', email: 'buyer-stage@dendro.test', name: 'Синтетический покупатель staging' },
  { role: 'supplier', id: '00000000-0000-4000-8000-000000000132', company: '00000000-0000-4000-8000-000000000142',
    bin: '991240000192', email: 'supplier-stage@dendro.test', name: 'Синтетический поставщик staging' },
];

function save(path, value) {
  writeFileSync(path + '.tmp', JSON.stringify(value), { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

async function useLocalSeedCommands() {
  // Keep the shared seed CLI restricted to an in-container loopback connection.
  const relay = createServer(client => {
    const upstream = createConnection(5432, 'database');
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  try {
    const local = new URL(database);
    local.hostname = '127.0.0.1';
    local.port = String(relay.address().port);
    for (const script of ['scripts/seed-demo.js', 'scripts/seed-catalog-preview.js']) {
      await exec(process.execPath, [script], {
        cwd: '/app/backend',
        env: { ...process.env, MIGRATION_DATABASE_URL: local.href },
        timeout: 45000,
      });
    }
  } finally {
    await new Promise(resolve => relay.close(resolve));
  }
}

function readAccounts() {
  try {
    return JSON.parse(readFileSync(credentials, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return Object.fromEntries(accounts.map(entry => [entry.role, {
      email: entry.email, password: randomBytes(20).toString('base64url'),
    }]));
  }
}

async function initialize(db) {
  await migrate(database.href);
  await useLocalSeedCommands();
  const login = readAccounts();
  await db.query('BEGIN');
  for (const account of accounts) {
    const { email, password } = login[account.role];
    if (email !== account.email || !/^[A-Za-z0-9_-]{27}$/.test(password)) throw new Error('Invalid staged credentials');
    const hash = await hashPassword(password);
    await db.query('INSERT INTO dendro.auth_users (id) VALUES ($1) ON CONFLICT DO NOTHING', [account.id]);
    await db.query(`
      INSERT INTO dendro.auth_contacts (user_id, kind, address) VALUES ($1, 'email', $2)
      ON CONFLICT (kind, address) DO NOTHING
    `, [account.id, email]);
    const { rowCount } = await db.query(
      "SELECT 1 FROM dendro.auth_contacts WHERE user_id = $1 AND kind = 'email' AND address = $2", [account.id, email],
    );
    if (rowCount !== 1) throw new Error('Staging contact is already assigned');
    await db.query(`
      INSERT INTO dendro.auth_passwords (user_id, password_hash) VALUES ($1, $2)
      ON CONFLICT (user_id) DO NOTHING
    `, [account.id, hash]);
    await db.query(`
      INSERT INTO dendro.companies (id, bin, legal_name, region_code, buyer, supplier, status)
      VALUES ($1, $2, $3, 'DEMO-ALA', $4, $5, 'verified') ON CONFLICT (id) DO NOTHING
    `, [account.company, account.bin, account.name, account.role === 'buyer', account.role === 'supplier']);
    await db.query(`
      INSERT INTO dendro.company_members (company_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING
    `, [account.company, account.id]);
  }
  await db.query('INSERT INTO dendro.auth_users (id, mfa_required) VALUES ($1, true) ON CONFLICT DO NOTHING', [staffId]);
  await db.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [staffId]);
  save(credentials, login);
  await db.query('COMMIT');
}

async function moderator(db) {
  const token = createToken();
  const lifetime = 1800;
  await db.query('BEGIN');
  await db.query('SELECT id FROM dendro.auth_users WHERE id = $1 FOR UPDATE', [staffId]);
  await db.query('UPDATE dendro.auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [staffId]);
  await db.query(`
    INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
    VALUES ($1, $2, now() + make_interval(secs => $3), 'mfa')
  `, [tokenDigest(token), staffId, lifetime]);
  save(operatorFile, { origins: [], cookies: [{
    name: '__Host-dendro-session', value: token, domain: '127.0.0.1', path: '/',
    expires: Math.floor(Date.now() / 1000) + lifetime, secure: true, httpOnly: true, sameSite: 'Strict',
  }] });
  await db.query('COMMIT');
}

const commands = { initialize, moderator };
const work = commands[process.argv[2]];
if (typeof work !== 'function' || !Object.hasOwn(commands, process.argv[2])) throw new Error('Unknown staging setup action');

const db = new pg.Client({ connectionString: database.href, connectionTimeoutMillis: 5000 });
try {
  await db.connect();
  await work(db);
} catch (error) {
  await db.query('ROLLBACK').catch(() => {});
  process.stderr.write('Staging setup failed (' + (typeof error.code === 'string' ? error.code : 'operation') + ')\n');
  process.exitCode = 1;
} finally {
  await db.end();
}
