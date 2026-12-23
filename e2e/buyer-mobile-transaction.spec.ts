import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow } from './fixtures.js';

test.use({ serviceWorkers: 'block' });

test('completes the buyer order and payment handoff on mobile', async ({
  page,
}, testInfo) => {
  await page.route(/\/api\/v1\/public\/orders(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    await route.fulfill({
      contentType: 'application/json',
      status: 201,
      body: JSON.stringify({
        data: {
          id: 'e2e-mobile-order',
          status: 'pending',
          currency: 'AUD',
          subtotalAmount: 4800,
          discountAmount: 0,
          couponCode: null,
          totalAmount: 4800,
        },
      }),
    });
  });
  await page.route(
    '**/api/v1/public/orders/e2e-mobile-order/checkout',
    async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        status: 200,
        body: JSON.stringify({
          data: {
            url: 'https://checkout.example.test/session/e2e-mobile-order',
            expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          },
        }),
      });
    },
  );
  await page.route(
    '**/api/v1/public/orders/e2e-mobile-order/payment-status',
    async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        status: 200,
        body: JSON.stringify({ data: { paymentStatus: 'pending' } }),
      });
    },
  );

  await page.goto('/products/e2e-product?lang=en-US');
  const orderForm = page.getByRole('region', { name: 'Place an order' });
  await expect(orderForm).toBeVisible();
  await orderForm
    .getByRole('textbox', { name: 'Contact details' })
    .fill('buyer@example.test');
  await orderForm.getByRole('button', { name: 'Submit order' }).click();

  await expect(orderForm.getByRole('status')).toContainText('Order submitted.');
  await expect(
    orderForm.getByText('e2e-mobile-order', { exact: true }),
  ).toBeVisible();
  await expect(orderForm.getByText('A$48.00', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: testInfo.outputPath('buyer-order-payment-panel.png'),
    fullPage: true,
  });

  await orderForm.getByRole('button', { name: 'Pay online' }).click();
  await expect(
    orderForm.getByRole('link', { name: 'Continue to secure payment' }),
  ).toBeVisible();
  await expect(
    orderForm.getByRole('img', { name: 'Scan to pay' }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await orderForm.getByRole('link', { name: 'View payment status' }).click();
  await expect(page).toHaveURL(/\/o\/e2e-mobile-order/);
  await expect(page.locator('main').getByRole('status')).toContainText(
    /Payment status.*Pending/i,
  );
  await expect(
    page.getByText(
      'Payment confirmation is pending. This page checks automatically.',
    ),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
