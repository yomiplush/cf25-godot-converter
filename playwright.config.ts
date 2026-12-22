import { defineConfig } from '@playwright/test';

const PORT = 5199;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    acceptDownloads: true,
  },
  webServer: {
    // Test the production bundle, not the dev server: the design requires the
    // page to be silent after the first load, and HMR would hide a regression.
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 120000,
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // Early signal only: the full browser matrix is a P6 acceptance item.
    { name: 'firefox', use: { browserName: 'firefox' } },
  ],
});