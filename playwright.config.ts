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
    // Bind explicitly: on CI runners `localhost` can resolve to IPv6 only, and
    // the health check below uses 127.0.0.1.
    command: `npm run build && npx vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 120000,
    // Keep the server log in CI so a startup failure is visible in the job output.
    stdout: 'pipe',
    stderr: 'pipe',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // Early signal only: the full browser matrix is a P6 acceptance item.
    { name: 'firefox', use: { browserName: 'firefox' } },
  ],
});