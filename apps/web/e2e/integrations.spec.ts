import { createServer, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Needs the seeded stack plus the worker (imports run there). A local server stands in for GitHub.
async function signIn(page: Page, who: 'lead' | 'qa') {
  await page.goto('/login');
  await page.getByLabel('Email').fill(`${who}@qaforge.dev`);
  await page.getByLabel('Password').fill('qaforge-demo-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/acme/);
}
const PAGE = '/acme/p/PAY/settings/integrations';
const stamp = Date.now() % 100000;
const ISSUE = `Saved cards at checkout ${stamp}`;

let server: Server;
let base = '';
test.beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/repos/acme/shop') return res.end(JSON.stringify({ full_name: 'acme/shop', has_issues: true }));
      if (req.url!.startsWith('/repos/acme/shop/issues?'))
        return res.end(
          JSON.stringify([
            { number: stamp, html_url: `https://github.example/acme/shop/issues/${stamp}`, title: ISSUE, body: 'As a buyer I can save a card.', labels: [] },
          ]),
        );
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(() => server.close());

test('connect GitHub, test it, import requirements and see the link', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, 'lead');
  await page.goto(PAGE);
  await expect(page.getByRole('link', { name: 'Integrations' })).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: 'Add integration' }).first().click();
  await page.getByRole('menuitem', { name: 'GitHub Issues' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Shop repo ${stamp}`);
  await dialog.getByLabel('Owner').fill('acme');
  await dialog.getByLabel('Repository').fill('shop');
  await dialog.getByLabel('Access token').fill('ghp_e2e_token');
  await dialog.getByLabel('API URL').fill(base);
  await dialog.getByLabel(/Open an issue for each new bug/).uncheck();
  await dialog.getByRole('button', { name: 'Connect' }).click();

  // The inbound URL is shown once, with setup steps.
  await expect(page.getByLabel('New inbound webhook URL')).toHaveValue(/\/v1\/hooks\/integrations\//);
  const card = page.getByRole('listitem').filter({ hasText: `Shop repo ${stamp}` });
  await expect(card.getByText('acme/shop')).toBeVisible();

  await card.getByRole('button', { name: 'Test' }).click();
  await expect(page.getByText('GitHub repository acme/shop')).toBeVisible();

  await card.getByRole('button', { name: 'Import' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  const activity = page.getByRole('dialog', { name: /Activity/ });
  await expect(activity.getByText('1 found, 1 new, 0 updated')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');

  await page.goto('/acme/p/PAY/requirements');
  await page.getByRole('link', { name: new RegExp(ISSUE) }).first().click();
  await expect(page.getByRole('link', { name: `GitHub Issues issue #${stamp}` })).toHaveAttribute(
    'href',
    `https://github.example/acme/shop/issues/${stamp}`,
  );

  // Clean up so reruns start from the same list.
  await page.goto(PAGE);
  page.once('dialog', (d) => void d.accept());
  await card.getByRole('button', { name: `More actions for Shop repo ${stamp}` }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await expect(card).toHaveCount(0);
});

test('integrations page is accessible and read-only for QA engineers', async ({ page }) => {
  await signIn(page, 'qa');
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { name: 'Project settings' })).toBeVisible();
  await expect(page.getByText(/Slack/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add integration' })).toHaveCount(0);
  await page.addStyleTag({ content: '[data-sonner-toaster]{display:none!important}' });
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
});
