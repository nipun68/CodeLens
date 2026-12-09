import { test, expect } from '@playwright/test';

async function goNav(page, name) {
  const menuBtn = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await menuBtn.isVisible()) {
    await menuBtn.click();
  }
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name }).click();
}

test.describe('CodeLens SaaS Features (XYZ, AI Mentor, Career Goal, Razorpay Billing & Invoices)', () => {
  test('Renders XYZ Help Bot, AI Mentor, Career Goal Mode, Plans & billing, and Razorpay Checkout Flow', async ({ page }) => {
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    // 1. Open Workspace & verify floating LensAI Help Assistant opens, drags across screen, and closes cleanly
    await page.goto('/#workspace');
    const launcher = page.getByRole('button', { name: 'Open LensAI Assistant' });
    await expect(launcher).toBeVisible();

    // Drag closed launcher across the viewport without accidentally opening it
    const initialLauncherBox = await launcher.boundingBox();
    expect(initialLauncherBox).toBeTruthy();
    await page.mouse.move(initialLauncherBox.x + initialLauncherBox.width / 2, initialLauncherBox.y + initialLauncherBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(60, 120, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByRole('dialog', { name: 'LensAI CodeLens Assistant' })).toHaveCount(0);
    const movedLauncherBox = await launcher.boundingBox();
    expect(movedLauncherBox.x).toBeLessThan(initialLauncherBox.x - 40);
    expect(movedLauncherBox.y).toBeLessThan(initialLauncherBox.y - 40);

    // Click launcher to open, verify dialog, then drag open panel header back toward top-right
    await launcher.click();
    const dialog = page.getByRole('dialog', { name: 'LensAI CodeLens Assistant' });
    await expect(dialog).toBeVisible();
    await expect(page.getByText(/Ask about execution, visualizers, plans, or billing/i)).toBeVisible();

    const header = dialog.locator('.xyz-panel-header');
    const initialHeaderBox = await header.boundingBox();
    const viewport = page.viewportSize();
    const hasHorizontalSlack = viewport && (viewport.width - initialHeaderBox.width > 80);
    await page.mouse.move(initialHeaderBox.x + 80, initialHeaderBox.y + initialHeaderBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      initialHeaderBox.x + (hasHorizontalSlack ? 180 : 80),
      initialHeaderBox.y + 80,
      { steps: 8 }
    );
    await page.mouse.up();
    const movedHeaderBox = await header.boundingBox();
    if (hasHorizontalSlack) {
      expect(movedHeaderBox.x).toBeGreaterThan(initialHeaderBox.x + 40);
    }
    expect(movedHeaderBox.y).toBeGreaterThan(initialHeaderBox.y + 30);

    await page.getByRole('button', { name: 'Close LensAI Assistant' }).click();
    await expect(page.getByRole('dialog', { name: 'LensAI CodeLens Assistant' })).toHaveCount(0);

    // 2. Navigate to AI Mentor & verify Usage Indicator + static inspection notice
    await goNav(page, 'AI Mentor');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('CodeLens');
    await expect(page.getByText(/AI Mentor quota/i)).toBeVisible();
    await expect(page.getByText(/Static Inspection Mode/i)).toBeVisible();

    // 3. Navigate to Career Goals & verify roadmap + assessment + disclaimer
    await goNav(page, 'Career Goals');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Target your');
    await expect(page.getByText(/does not guarantee job placement/i)).toBeVisible();
    await page.getByRole('button', { name: 'Save assessment' }).click();

    // 4. Navigate to Algorithms & verify Free Array + Pro gate on Stack
    await goNav(page, 'Algorithms');
    await expect(page.getByText('Stack Visualizer requires Pro')).toBeVisible();

    // 5. Navigate to Plans & billing & verify server-driven catalog + enabled Upgrade button + Billing History + no horizontal overflow
    await goNav(page, 'Plans & billing');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Invest in your');
    const proUpgradeBtn = page.getByRole('button', { name: /Upgrade to Pro with Razorpay|Explore Pro/i });
    await expect(proUpgradeBtn).toBeVisible();
    await expect(proUpgradeBtn).toBeEnabled();
    await expect(page.getByRole('heading', { name: /Invoices & receipts/ })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // 6. Verify /billing?orderId=... return route renders PaymentResult page safely
    await page.goto('/billing?orderId=CL-ORD-CHECK');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Payment');

    expect(errors).toEqual([]);
  });
});
