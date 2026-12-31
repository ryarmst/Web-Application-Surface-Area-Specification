import { defineConfig, devices } from "@playwright/test";

const SPEED = /scale\.spec\.ts$/;
const chromium = { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } };

// Runs against the production build: `npm run build` first, then `npm run e2e`.
// The scale fixture must exist (`npm run scale-fixture`).
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: "http://127.0.0.1:4173/", viewport: { width: 1440, height: 900 }, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", testIgnore: SPEED, use: chromium },
    // Alone, once the others are done: a test that runs at the same time takes the processor from it.
    { name: "speed", testMatch: SPEED, dependencies: ["chromium"], use: chromium },
  ],
  webServer: { command: "npx vite preview --host 127.0.0.1 --port 4173 --strictPort", url: "http://127.0.0.1:4173/", reuseExistingServer: !process.env.CI },
});
