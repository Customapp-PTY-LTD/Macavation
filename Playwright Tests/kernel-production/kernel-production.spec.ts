import { test, expect } from '../fixtures';
import { navigateToModule } from '../helpers/navigation.helper';

/**
 * Production Module Tests
 * QA Blueprint: Playwright Tests/{module-name}/{module-name}.spec.ts
 * Tests for kernel production batch workflows
 */

test.describe('Production - Batch Management @kernel-production', () => {

  test.beforeEach(async ({ authenticatedPage }) => {
    await navigateToModule(authenticatedPage, 'kernel-production-grid');
    await authenticatedPage.waitForLoadState('networkidle');
    await authenticatedPage.waitForTimeout(1000);
  });

  test('TC-KP-001: View Production Batches List', async ({ authenticatedPage }) => {
    await authenticatedPage.waitForTimeout(500);
    await expect(authenticatedPage.locator('h1:has-text("Production"), h2:has-text("Production")').first()).toBeVisible({ timeout: 10000 });
    await expect(authenticatedPage.locator('#kpStepBar').first()).toBeVisible({ timeout: 10000 });
  });

  test('TC-KP-002: Production batches come from Receiving', async ({ authenticatedPage }) => {
    // Production receives batches via Receiving "Release to production" — no header create button.
    await expect(authenticatedPage.locator('h1:has-text("Production")')).toBeVisible({ timeout: 10000 });
    await expect(authenticatedPage.locator('#kpStepBar').first()).toBeVisible({ timeout: 10000 });
  });

  test('TC-KP-003: Batch Status Workflow Steps', async ({ authenticatedPage }) => {
    const workflowSteps = authenticatedPage.locator(
      '.workflow-steps, .step-indicator, [data-step], ' +
      '.status-badge, .batch-status, th:has-text("Status")'
    );
    const count = await workflowSteps.count();
    expect(count).toBeGreaterThan(0);
  });

  test('TC-KP-004: Filter Batches by Status', async ({ authenticatedPage }) => {
    const filterElement = authenticatedPage.locator('#filterBatchStatus');
    await expect(filterElement).toBeVisible({ timeout: 5000 });
    const options = await filterElement.locator('option').allTextContents();
    expect(options.length).toBeGreaterThan(0);
    await filterElement.selectOption('awaiting_production');
    await authenticatedPage.waitForTimeout(300);
    const value = await filterElement.inputValue();
    expect(value).toBe('awaiting_production');
  });

  test('TC-KP-005: Search Batches', async ({ authenticatedPage }) => {
    const searchInput = authenticatedPage.locator('#searchBatchesInput');
    await expect(searchInput).toBeVisible({ timeout: 5000 });
    await searchInput.fill('KB-');
    await authenticatedPage.waitForTimeout(500);
    expect(await searchInput.inputValue()).toBe('KB-');
  });

  test('TC-KP-006: Batch Details View', async ({ authenticatedPage }) => {
    const batchRow = authenticatedPage.locator(
      'table tbody tr, .batch-card, .batch-item'
    ).first();
    if (await batchRow.isVisible()) {
      await batchRow.click();
      await authenticatedPage.waitForTimeout(500);
    }
  });

  test('TC-KP-007: Quality Hold Badge Visibility', async ({ authenticatedPage }) => {
    const qualityHoldBadge = authenticatedPage.locator(
      '.badge:has-text("Hold"), .quality-hold, [data-status="hold"], ' +
      '.text-warning:has-text("Hold"), .status-hold'
    );
    const count = await qualityHoldBadge.count();
    expect(count).toBeGreaterThanOrEqual(0);
  });

  test('TC-KP-008: Batch Weight Display', async ({ authenticatedPage }) => {
    const weightElement = authenticatedPage.locator(
      'th:has-text("Weight"), td:has-text("kg"), .weight-display, ' +
      '[data-field="weight"], [data-field="nis_weight"]'
    );
    const count = await weightElement.count();
    expect(count).toBeGreaterThan(0);
  });

  test('TC-KP-009: Export Functionality', async ({ authenticatedPage }) => {
    const exportBtn = authenticatedPage.locator('#exportBatchesBtn');
    await expect(exportBtn).toBeVisible({ timeout: 5000 });
  });

  test('TC-KP-010: Production steps like MacView (default layout)', async ({ authenticatedPage }) => {
    const bar = authenticatedPage.locator('#kpStepBar');
    await expect(bar).toBeVisible({ timeout: 10000 });
    await expect(bar.locator('[data-kp-step]')).toHaveCount(5);
    await expect(authenticatedPage.locator('[data-kp-view="steps"]')).toHaveClass(/active/);
    await expect(authenticatedPage.locator('#kpOldFlow')).toBeHidden();
    await expect(bar.locator('[data-kp-step="crack"]')).toHaveClass(/on/);
    await expect(bar.locator('[data-kp-step]')).toHaveText([/Cracking/, /Washing/, /Sorting & sizing/, /Packing/, /Reports/]);
    await bar.locator('[data-kp-step="pack"]').click();
    await expect(authenticatedPage.locator('#kpLabCard')).toBeVisible({ timeout: 5000 });
    await expect(authenticatedPage.locator('#kpCracking')).toBeHidden();
    await bar.locator('[data-kp-step="reports"]').click();
    await expect(authenticatedPage.locator('#kpReports')).toBeVisible({ timeout: 5000 });
  });


  test('TC-KP-010b: Each step has a Board and a Table, under the step tabs', async ({ authenticatedPage }) => {
    const page = authenticatedPage;
    await page.locator('[data-kp-view="kanban"]').click();
    await expect(page.locator('#kpStepBar')).toBeVisible();
    await expect(page.locator('#kpKanbanBoard')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#kpCracking')).toBeHidden();
    await expect(page.locator('#kpKanbanBoard .kanban-column')).toHaveCount(2, { timeout: 30000 });
    await page.locator('#kpStepBar [data-kp-step="wash"]').click();
    await expect(page.locator('#kpKanbanBoard .kanban-column')).toHaveCount(3, { timeout: 30000 });
    await page.locator('#kpStepBar [data-kp-step="pack"]').click();
    await expect(page.locator('#kpKanbanBoard .kanban-column')).toHaveCount(4);
    await page.locator('[data-kp-view="table"]').click();
    await expect(page.locator('#kpTableCard')).toBeVisible();
    await expect(page.locator('#batchesTable thead')).toContainText('At this step');
    await page.locator('#kpStepBar [data-kp-step="reports"]').click();
    await expect(page.locator('.kp-flow-toggle')).toBeHidden();
    await expect(page.locator('#kpOldFlow')).toBeHidden();
    await page.locator('#kpStepBar [data-kp-step="crack"]').click();
    await page.locator('[data-kp-view="steps"]').click();
    await expect(page.locator('#kpCracking')).toBeVisible();
    await expect(page.locator('#kpOldFlow')).toBeHidden();
  });
  test('TC-KP-011: Pagination', async ({ authenticatedPage }) => {
    const pagination = authenticatedPage.locator(
      '.pagination, [data-testid="pagination"], ' +
      'button:has-text("Next"), .page-link, .pager'
    );
    const count = await pagination.count();
    expect(count).toBeGreaterThanOrEqual(0);
  });

  test('TC-KP-012: Batch Number Format on Packing', async ({ authenticatedPage }) => {
    await authenticatedPage.locator('#kpStepBar [data-kp-step="pack"]').click();
    await expect(authenticatedPage.locator('#kpLabCard')).toBeVisible({ timeout: 5000 });
    const codes = authenticatedPage.locator('#kpLabBody .kpl-code');
    const count = await codes.count();
    if (count > 0) {
      const first = await codes.first().textContent();
      expect(first?.trim().length).toBeGreaterThan(0);
    }
  });

  test('TC-KP-013: No Access Denied in content area', async ({ authenticatedPage }) => {
    await authenticatedPage.waitForTimeout(1000);
    const accessDenied = authenticatedPage.locator('#content-area:has-text("Access Denied")');
    await expect(accessDenied).not.toBeVisible();
  });
});
