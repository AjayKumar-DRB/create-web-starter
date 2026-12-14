import { expect, test } from '@playwright/test';

test.describe('Full-Stack Auth & Dynamic Theme E2E', () => {
  test('unauthenticated / redirects to /login, user can register and access dashboard', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/);

    await page.getByRole('link', { name: 'Register' }).click();
    await expect(page).toHaveURL(/\/register/);

    const uniqueEmail = `e2e-${Date.now()}@example.com`;
    await page.getByLabel('Name').fill('E2E User');
    await page.getByLabel('Email').fill(uniqueEmail);
    await page.getByLabel('Password').fill('Password123!');
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText('Welcome back, E2E User')).toBeVisible();

    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page).toHaveURL(/\/login/);
  });
});
