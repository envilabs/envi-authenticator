import { defineConfig } from "@playwright/test";

export default defineConfig({ testDir: "test", timeout: 20_000, fullyParallel: true, workers: 3, reporter: "list", use: { channel: "chromium" } });
