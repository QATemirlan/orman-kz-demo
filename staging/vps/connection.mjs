import { readFileSync } from 'node:fs';

export function isolatedDatabaseUrl(role) {
  if (role !== 'app' && role !== 'migrator') throw new Error('Unsupported staging database role');
  const password = readFileSync('/run/stage/db-' + role, 'utf8').trim();
  if (!/^[a-f0-9]{48}$/.test(password)) throw new Error('Invalid staging database secret');
  return new URL('postgresql://dendro_' + role + ':' + password + '@database:5432/dendro_stage');
}

export const runtimeDirectory = '/run/stage/runtime';
export const socketPath = runtimeDirectory + '/stage.sock';
export const stageOrigin = 'https://127.0.0.1:4443';
