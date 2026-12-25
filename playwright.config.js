import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test',
  globalSetup: './test/setup.js',
  timeout: 60_000,
  expect: { timeout: 12_000 },
  fullyParallel: true,
  workers: 3, // each test runs two or three whole browsers
  reporter: 'list',
});
