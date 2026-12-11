function portFrom(value) {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return Number(value);
}

export function readDatabaseUrl(env, key) {
  const value = env[key];
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must be a PostgreSQL connection URL`);
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || url.pathname.length < 2) {
    throw new Error(`${key} must specify a PostgreSQL host, user and database`);
  }
  return url;
}

export function readLocalDatabaseUrl(env, key, databaseNames) {
  const url = readDatabaseUrl(env, key);
  const database = url.pathname.slice(1);
  if (!['127.0.0.1', '[::1]'].includes(url.hostname) ||
      !databaseNames.includes(database) || url.search || url.hash) {
    throw new Error(`${key} must point to an allowed loopback database without URL options`);
  }
  return url;
}

export function readConfig(env = process.env) {
  const host = env.HOST ?? '127.0.0.1';
  if (!host || /\s/.test(host)) {
    throw new Error('HOST must specify a listening address');
  }

  return {
    host,
    port: portFrom(env.PORT ?? '3001'),
    databaseUrl: readDatabaseUrl(env, 'DATABASE_URL').href,
  };
}

export function readTestAuthConfig(env, host) {
  if (env.AUTH_MESSAGE_TRANSPORT === undefined) return null;
  if (env.AUTH_MESSAGE_TRANSPORT !== 'memory' || env.NODE_ENV === 'production' ||
      !['127.0.0.1', '::1'].includes(host)) {
    throw new Error('The AUTH-001 test transport requires a loopback development server');
  }
  let origin;
  try {
    origin = new URL(env.AUTH_ORIGIN);
  } catch {
    throw new Error('AUTH_ORIGIN must be an HTTPS origin');
  }
  if (origin.protocol !== 'https:' || origin.href !== `${origin.origin}/`) {
    throw new Error('AUTH_ORIGIN must be an HTTPS origin');
  }
  if (!env.AUTH_RATE_LIMIT_SECRET || Buffer.byteLength(env.AUTH_RATE_LIMIT_SECRET) < 32) {
    throw new Error('AUTH_RATE_LIMIT_SECRET must contain at least 32 bytes');
  }
  if (env.AUTH_TRUST_PROXY !== undefined && env.AUTH_TRUST_PROXY !== 'loopback') {
    throw new Error('AUTH_TRUST_PROXY must be loopback when set');
  }
  readLocalDatabaseUrl(env, 'DATABASE_URL', ['dendro_dev', 'dendro_ci']);
  return {
    origin: origin.origin,
    rateLimitSecret: env.AUTH_RATE_LIMIT_SECRET,
    trustLoopbackProxy: env.AUTH_TRUST_PROXY === 'loopback',
  };
}
