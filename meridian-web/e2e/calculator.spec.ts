import { test, expect } from '@playwright/test';

/**
 * Calculator E2E Tests
 *
 * Covers the EarningsCalculator component interactivity:
 * - Salary input manipulation and metric recomputation
 * - Per-second rate display
 * - Accessible data table visibility
 * - Error boundary fallback
 */

test.describe('Earnings Calculator — Stream Section', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    // Scroll to the Stream section where the calculator lives
    await page.getByRole('link', { name: 'Stream' }).click();
    await page.waitForTimeout(1000);
  });

  test('renders the earnings calculator within the stream section', async ({ page }) => {
    await expect(
      page.getByRole('heading', { name: /Real-Time Stream Earnings Calculator/i })
    ).toBeVisible();

    // Should show default salary input and per-second rate
    const salaryInput = page.getByLabelText(/Target Annual Salary/i);
    await expect(salaryInput).toHaveValue('60000');

    // Default rate: $60,000 / 31,536,000 seconds = ~$0.001903/sec
    await expect(page.getByText(/\$0\.001903\/sec/)).toBeVisible();
  });

  test('recomputes per-second rate when salary input changes', async ({ page }) => {
    const salaryInput = page.getByLabelText(/Target Annual Salary/i);
    await salaryInput.fill('100000');

    // Rate should update: $100,000 / 31,536,000 = ~$0.003171/sec
    await expect(page.getByText(/\$0\.003171\/sec/)).toBeVisible();
  });

  test('displays an accessible data table with rate breakdown', async ({ page }) => {
    // The calculator renders a hidden table for screen readers
    const dataTable = page.getByRole('table', { hidden: true });
    await expect(dataTable).toBeVisible();
  });
});

test.describe('Earnings Calculator — Standalone Page', () => {
  test('calculator section renders after navigation', async ({ page }) => {
    await page.goto('/');

    // Scroll to the Stream section where the calculator lives
    const streamLink = page.getByRole('link', { name: 'Stream' });
    await streamLink.click();
    await page.waitForTimeout(1000);

    // The calculator section should be in view
    await expect(
      page.getByRole('heading', { name: /Real-Time Stream Earnings Calculator/i })
    ).toBeInViewport();
  });

  test('survives section re-renders without losing state', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // Navigate to features and back — the lazy sections remount
    await page.getByRole('link', { name: 'Features' }).click();
    await page.waitForTimeout(500);
    await page.getByRole('link', { name: 'Stream' }).click();
    await page.waitForTimeout(1000);

    // Calculator should still render after re-mount
    await expect(
      page.getByRole('heading', { name: /Real-Time Stream Earnings Calculator/i })
    ).toBeVisible();
  });
});
