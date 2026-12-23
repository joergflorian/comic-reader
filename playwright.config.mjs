import { defineConfig, devices } from '@playwright/test';

// WebKit ist der Motor hinter Safari auf iPad und iPhone. Echte iOS-Eigenheiten (iCloud, Home-Bildschirm,
// Notch, Gesten) kann das nicht nachstellen: dafür bleibt der Test am Gerät.
// Windows und Android laufen im installierten Edge (derselbe Motor wie Chrome), ohne Download.
const PORT = 8177;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 4,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, locale: 'de-DE', trace: 'retain-on-failure', screenshot: 'only-on-failure', serviceWorkers: 'block' },
  webServer: { command: `python tools/devserver.py ${PORT}`, url: `http://127.0.0.1:${PORT}/index.html`, reuseExistingServer: false },
  projects: [
    { name: 'ipad-quer', use: { ...devices['iPad Pro 11 landscape'] } },
    { name: 'ipad-hoch', use: { ...devices['iPad Pro 11'] } },
    { name: 'iphone', use: { ...devices['iPhone 13'] } },
    { name: 'windows', use: { ...devices['Desktop Edge'], channel: 'msedge', viewport: { width: 1366, height: 768 } } },
    { name: 'android', use: { ...devices['Galaxy Tab S4 landscape'], channel: 'msedge' } },
  ],
});
