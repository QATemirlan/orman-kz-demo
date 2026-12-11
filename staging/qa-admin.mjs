import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createToken, tokenDigest } from '../backend/src/auth/crypto.js';
import { readLocalDatabaseUrl } from '../backend/src/config.js';

const requireBackend = createRequire(new URL('../backend/package.json', import.meta.url));
const pg = requireBackend('pg');
const state = process.env.DENDRO_STAGE_STATE || fileURLToPath(new URL('./.runtime/', import.meta.url));
const proof = readFileSync(join(state, 'database.env'), 'utf8');
const secret = /^DENDRO_STAGE_DB_MIGRATOR=([a-f0-9]{48})$/m.exec(proof)?.[1];
if (!secret) throw new Error('Use the generated isolated staging database settings');
const database = readLocalDatabaseUrl({
  STAGE_DATABASE: 'postgresql://dendro_migrator:' + secret + '@127.0.0.1:55433/dendro_stage',
}, 'STAGE_DATABASE', ['dendro_stage']);

const db = new pg.Client({ connectionString: database.href, connectionTimeoutMillis: 2000 });
const session = createToken();
const validForSeconds = 1800;
const statePath = resolve(state, 'qa-admin-state.json');
let descriptor;
let issued = false;
try {
  descriptor = openSync(statePath, 'wx', 0o600);
  await db.connect();
  await db.query('BEGIN');
  const { rows: [user] } = await db.query('INSERT INTO dendro.auth_users (mfa_required) VALUES (true) RETURNING id');
  await db.query('INSERT INTO dendro.platform_moderators (user_id) VALUES ($1)', [user.id]);
  await db.query(`
    INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
    VALUES ($1, $2, now() + make_interval(secs => $3), 'mfa')
  `, [tokenDigest(session), user.id, validForSeconds]);
  writeFileSync(descriptor, JSON.stringify({ origins: [], cookies: [{
    name: '__Host-dendro-session', value: session, domain: '127.0.0.1',
    path: '/', expires: Math.floor(Date.now() / 1000) + validForSeconds, httpOnly: true, secure: true, sameSite: 'Strict',
  }] }));
  await db.query('COMMIT');
  issued = true;
  process.stdout.write('Short-lived moderator fixture saved to ' + statePath + '\n');
} catch {
  await db.query('ROLLBACK').catch(() => {});
  process.stderr.write('Could not create the staging moderator fixture. Check staging and the target state file.\n');
  process.exitCode = 1;
} finally {
  if (descriptor !== undefined) {
    closeSync(descriptor);
    if (!issued) unlinkSync(statePath);
  }
  await db.end();
}
