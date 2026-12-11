const { test, expect } = require('@playwright/test');

for (const route of ['/', '/demo/']) {
  test(`serves ${route} as HTML for GET and HEAD`, async ({ request }) => {
    const page = await request.get(route);
    expect(page.status()).toBe(200);
    expect(page.headers()['content-type']).toMatch(/^text\/html\b/);
    expect(await page.text()).toContain('market-title');

    const head = await request.head(route);
    expect(head.status()).toBe(200);
    expect(head.headers()['content-length']).toBe(page.headers()['content-length']);
    expect(await head.text()).toBe('');
  });
}

test('redirects the demo URL to its canonical path', async ({ request }) => {
  const response = await request.get('/demo', { maxRedirects: 0 });
  expect(response.status()).toBe(308);
  expect(response.headers().location).toBe('/demo/');
});

for (const [asset, mediaType] of [
  ['components.css', 'text/css'],
  ['fonts/inter-cyrillic.woff2', 'font/woff2'],
  ['icons/catalog.svg', 'image/svg+xml'],
  ['images/hero-nursery.webp', 'image/webp'],
]) {
  test(`serves ${asset} with its media type`, async ({ request }) => {
    const response = await request.get(`/assets/dendro/${asset}`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type'].split(';')[0]).toBe(mediaType);
    expect((await response.body()).length).toBeGreaterThan(0);
  });
}

test('returns 404 for unknown paths and missing assets', async ({ request }) => {
  expect((await request.get('/not-a-demo-route')).status()).toBe(404);
  expect((await request.get('/assets/dendro/missing-asset.css')).status()).toBe(404);
});

test('does not accept writes to a static page', async ({ request }) => {
  const response = await request.post('/');
  expect(response.status()).toBe(405);
  expect(response.headers().allow).toBe('GET, HEAD');
});
