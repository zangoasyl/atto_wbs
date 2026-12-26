// Browser-Tests gegen das laufende Entwicklungs-Redmine (dev/up, dev/seed).
// Browser: ATTO_WBS_BROWSERS=chromium,firefox,webkit (Vorgabe: chromium). WebKit braucht Systembibliotheken,
// die nicht jeder Rechner hat – dafür gibt es dev/e2e-webkit (läuft im Playwright-Image).
import { defineConfig } from '@playwright/test';

const browsers = (process.env.ATTO_WBS_BROWSERS || 'chromium').split(',').map((name) => name.trim()).filter(Boolean);

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  timeout: 30_000,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.ATTO_WBS_URL || 'http://127.0.0.1:3777',
    viewport: { width: 1440, height: 900 },
    locale: 'de-DE',
    screenshot: 'only-on-failure',
  },
  projects: browsers.map((name) => ({ name, use: { browserName: name } })),
});
