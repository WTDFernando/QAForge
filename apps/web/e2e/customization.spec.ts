import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Needs the seeded stack (PAY has "Customer impact" and "Browsers" on bugs and a "Payment failure" template).
async function signIn(page: Page, who: 'lead' | 'client') {
  await page.goto('/login');
  await page.getByLabel('Email').fill(`${who}@qaforge.dev`);
  await page.getByLabel('Password').fill('qaforge-demo-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/acme/);
}
const SETTINGS = '/acme/p/PAY/settings/fields';
const stamp = Date.now() % 100000;

async function noSeriousA11y(page: Page) {
  const res = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id),
  ).toEqual([]);
}

test('add a field and use it with a template on a new bug', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, 'lead');
  await page.goto(SETTINGS);
  await expect(page.getByRole('link', { name: 'Fields & workflow' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const bugFields = page.getByRole('list', { name: 'Bugs fields' });
  await expect(bugFields.getByText('Customer impact')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Bug templates' }).getByText('Payment failure')).toBeVisible();
  await noSeriousA11y(page);

  // Add a choice field.
  const label = `Squad ${stamp}`;
  await page.getByRole('button', { name: 'Add field' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(label);
  await expect(dialog.getByText(`Key in the API and exports: squad_${stamp}`)).toBeVisible();
  await dialog.getByLabel('Type').click();
  await page.getByRole('option', { name: 'Single choice' }).click();
  await dialog.getByRole('button', { name: 'Add field' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/Add at least one option/);
  await dialog.getByLabel('Options').fill('Checkout | blue\nWallet');
  await dialog.getByRole('button', { name: 'Add field' }).click();
  await expect(dialog).toBeHidden();
  await expect(bugFields.getByText(label)).toBeVisible();

  // New bug from the template, with the new field.
  await page.goto('/acme/p/PAY/bugs');
  await page.getByRole('button', { name: 'New bug' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Template').click();
  await page.getByRole('option', { name: 'Payment failure' }).click();
  await expect(form.getByLabel('Step 1', { exact: true })).toHaveValue('Add an item to the cart');
  await expect(form.getByLabel('Expected', { exact: true })).toHaveValue(/Payment succeeds/);
  await form.getByLabel('Title', { exact: true }).fill(`Card payment times out ${stamp}`);
  await form.getByLabel(label).click();
  await page.getByRole('option', { name: 'Checkout' }).click();
  await form.getByRole('checkbox', { name: 'Safari' }).check();
  await noSeriousA11y(page);
  await form.getByRole('button', { name: 'Create bug' }).click();
  await expect(form).toBeHidden();

  await page.getByRole('button', { name: 'Open' }).click();
  const card = page.getByRole('region', { name: 'Fields' });
  await expect(card.getByText('Checkout')).toBeVisible();
  await expect(card.getByText('Medium')).toBeVisible(); // from the template
  await expect(card.getByText('Safari')).toBeVisible();

  // Edit a value from the bug page.
  await card.getByRole('button', { name: 'Edit fields' }).click();
  await page.getByRole('dialog').getByLabel('Customer impact').click();
  await page.getByRole('option', { name: 'High' }).click();
  await page.getByRole('button', { name: 'Save fields' }).click();
  await expect(card.getByText('High')).toBeVisible();

  // Tidy up: archive the field so other runs start clean.
  await page.goto(SETTINGS);
  await page.getByRole('button', { name: `Archive ${label}` }).click();
  await expect(bugFields.getByText(label)).toBeHidden();
});

test('edit the bug workflow, see problems, then go back to the default', async ({ page }) => {
  await signIn(page, 'lead');
  await page.goto(SETTINGS);
  const box = (name: string) => page.getByRole('checkbox', { name, exact: true });
  await expect(box('New to In progress')).toBeChecked();

  // Leaving "Ready for retest" with no way out is refused.
  await box('Ready for retest to Closed').uncheck();
  await box('Ready for retest to Reopened').uncheck();
  await expect(page.getByRole('alert').filter({ hasText: 'could never be closed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save workflow' })).toBeDisabled();
  await page.getByRole('button', { name: 'Discard changes' }).click();

  await box('New to In progress').uncheck();
  await page.getByRole('button', { name: 'Save workflow' }).click();
  await expect(page.getByText('Custom workflow', { exact: true })).toBeVisible();
  await noSeriousA11y(page);

  await page.getByRole('button', { name: 'Use the default' }).click();
  await expect(page.getByText('Default workflow', { exact: true })).toBeVisible();
  await expect(box('New to In progress')).toBeChecked();
});

test('clients see the setup but cannot change it', async ({ page }) => {
  await signIn(page, 'client');
  await page.goto(SETTINGS);
  await expect(page.getByText('A QA Lead or Admin can change it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add field' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'New to Triaged', exact: true })).toBeDisabled();
});
