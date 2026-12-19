import { defineConfig } from '@playwright/test';

const baseURL = process.env.ST_BASE_URL || process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:8000';

export default defineConfig({
    testDir: '.',
    testMatch: ['core-ui-smoke.e2e.js', 'sample.e2e.js', 'frontend/**/*.e2e.js'],
    testIgnore: [
        '**/node_modules/**',
        '**/dist/**',
        '**/*.api.e2e.js',
        '**/*.live.e2e.js',
    ],
    timeout: 60000,
    expect: {
        timeout: 10000,
    },
    use: {
        baseURL,
        headless: true,
        actionTimeout: 10000,
        navigationTimeout: 30000,
        video: 'only-on-failure',
        screenshot: 'only-on-failure',
    },
    webServer: {
        command: 'node server.js --browserLaunchEnabled=false',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 60000,
        cwd: '..',
    },
    workers: 1,
    fullyParallel: false,
});
