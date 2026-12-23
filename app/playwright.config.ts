import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test",
  timeout: 20_000,
  fullyParallel: true,
  workers: 3,
  reporter: "list",
  use: { channel: "chromium", baseURL: "http://localhost:1430", viewport: { width: 400, height: 680 } },
  webServer: { command: "bunx vite", url: "http://localhost:1430", reuseExistingServer: !process.env.CI },
});
