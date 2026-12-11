const path = require('node:path');
const { defineConfig } = require('@playwright/test');

const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;

module.exports = defineConfig({
  testDir: './specs',
  reporter: 'list',
  forbidOnly: Boolean(process.env.CI),
  workers: process.env.CI ? 1 : undefined,
  use: {
    baseURL,
    browserName: 'chromium',
  },
  webServer: {
    command: 'node server.js',
    cwd: path.resolve(__dirname, '..'),
    env: { PORT: String(port) },
    url: baseURL,
    reuseExistingServer: false,
  },
});
