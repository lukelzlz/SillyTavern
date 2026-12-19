import { test, expect } from '@playwright/test';
import { testSetup } from './frontend/frontent-test-utils.js';

test.describe('Core UI Smoke Baseline', () => {
    test.beforeEach(async ({ page }) => {
        test.setTimeout(30000);
        await testSetup.goST({ page });

        if (await testSetup.isLoginPage({ page })) {
            const userSelects = page.locator('#userList .userSelect');
            const userCount = await userSelects.count();
            if (userCount > 0) {
                await userSelects.first().click();
            }
        }

        // Wait for preloader to disappear with a strict timeout (avoid hanging)
        await page.locator('#preloader').waitFor({ state: 'detached', timeout: 15000 });
    });

    test('page loads with expected title and visible chat container', async ({ page }) => {
        await expect(page).toHaveTitle(/SillyTavern/, { timeout: 10000 });
        await expect(page.locator('#chat')).toBeVisible({ timeout: 10000 });
        await expect(page.locator('#sheld')).toBeVisible({ timeout: 10000 });
    });

    test('server health and core bridge endpoint respond successfully', async ({ page, request }) => {
        // Verify server ping health endpoint
        const pingRes = await request.post('/api/ping');
        expect(pingRes.ok()).toBeTruthy();

        // Verify Core Bridge status endpoint
        const statusRes = await request.get('/api/core/status');
        expect(statusRes.ok()).toBeTruthy();
        const statusData = await statusRes.json();
        expect(statusData.ok).toBe(true);
        expect(statusData.summary).toBeDefined();

        // Verify that client-side Core Bridge connection flag is established without calling internal business functions
        await page.waitForFunction(
            () => typeof window.coreBridge !== 'undefined' && window.coreBridge.isConnected === true,
            null,
            { timeout: 10000 },
        );
    });

    test('character drawer opens and character cards are visible in UI', async ({ page }) => {
        const drawerIcon = page.locator('#rightNavDrawerIcon');
        await expect(drawerIcon).toBeVisible({ timeout: 10000 });
        await drawerIcon.click();

        const charactersBlock = page.locator('#rm_print_characters_block');
        await expect(charactersBlock).toBeVisible({ timeout: 10000 });

        const firstCharacter = charactersBlock.locator('.character_select').first();
        await expect(firstCharacter).toBeVisible({ timeout: 10000 });

        const characterName = firstCharacter.locator('.ch_name');
        await expect(characterName).toBeVisible({ timeout: 10000 });
        const nameText = await characterName.textContent();
        expect(nameText?.trim().length).toBeGreaterThan(0);
    });


});
