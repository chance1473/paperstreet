import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const localApp = process.env.PAPERSTREET_E2E_LOCAL_URL;

test("a paper trader filters past trades in the ledger", async ({ page }) => {
  if (!localApp) {
    test.skip(true, "Set PAPERSTREET_E2E_LOCAL_URL for an isolated local app and database.");
    return;
  }
  const app = new URL(localApp);
  expect(app.protocol).toBe("http:");
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(app.hostname);
  test.setTimeout(120_000);

  const account = `ledger${randomUUID().replaceAll("-", "").slice(0, 12)}`;

  await test.step("Sign up a fresh paper account", async () => {
    await page.goto(app.origin);
    await page.getByRole("link", { name: "Open an account" }).first().click();
    await page.getByLabel("Display name").fill("Ledger Verification");
    await page.getByLabel("Username").fill(account);
    await page.getByLabel("Email", { exact: true }).fill(`${account}@paperstreet.test`);
    await page.getByLabel("Password", { exact: true }).fill(randomUUID());
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
  });

  const buyOne = async (path: string, name: string) => {
    await page.goto(new URL(path, app.origin).toString());
    await expect(page.getByRole("heading", { name, exact: true }).first()).toBeVisible();
    await page.getByLabel("Quantity").fill("1");
    await page.getByRole("button", { name: "Review buy", exact: true }).click();
    await page.getByRole("button", { name: "Confirm buy", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
  };

  await test.step("Buy one stock share and one crypto unit", async () => {
    await buyOne("/asset/stock/AAPL", "AAPL");
    await buyOne("/asset/crypto/BTC", "BTC");
  });

  await page.getByRole("link", { name: "Transactions", exact: true }).first().click();
  await expect(page).toHaveURL(/\/transactions$/);
  await expect(page.getByRole("heading", { name: "Ledger" })).toBeVisible();

  const rows = page.getByRole("table").getByRole("rowgroup").last().getByRole("row");
  await test.step("The ledger shows time, asset, side, quantity, price and total", async () => {
    for (const column of ["Time", "Asset", "Side", "Qty", "Price", "Total"]) {
      await expect(page.getByRole("columnheader", { name: column, exact: true })).toBeVisible();
    }
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ has: page.getByRole("link", { name: "AAPL", exact: true }) })).toHaveCount(1);
    await expect(rows.filter({ has: page.getByRole("link", { name: "BTC", exact: true }) })).toHaveCount(1);
    await expect(rows.getByRole("cell", { name: /^buy$/i })).toHaveCount(2);
  });

  const buyRows = rows.filter({ has: page.getByRole("cell", { name: /^buy$/i }) });

  await test.step("The Buy chip keeps only buy rows", async () => {
    await page.getByRole("link", { name: "Buy", exact: true }).click();
    await expect(page).toHaveURL(/\/transactions\?side=buy$/);
    await expect(rows).toHaveCount(2);
    await expect(buyRows).toHaveCount(2);
  });

  await test.step("The Crypto chip and a symbol filter keep only matching rows", async () => {
    await page.getByRole("link", { name: "Crypto", exact: true }).click();
    await expect(page).toHaveURL(/\/transactions\?type=crypto$/);
    await expect(rows).toHaveCount(1);
    await expect(rows.filter({ has: page.getByRole("link", { name: "BTC", exact: true }) })).toHaveCount(1);

    await page.getByLabel("Filter by symbol").fill("BTC");
    await page.getByLabel("Filter by symbol").press("Enter");
    await expect(page).toHaveURL(/symbol=BTC/);
    await expect(rows).toHaveCount(1);
    await expect(rows.filter({ has: page.getByRole("link", { name: "BTC", exact: true }) })).toHaveCount(1);
  });

  await test.step("A filter that matches nothing shows the empty state and Clear filters restores the history", async () => {
    await page.getByLabel("Filter by symbol").fill("ZZZZ");
    await page.getByLabel("Filter by symbol").press("Enter");
    await expect(page.getByText("No transactions match these filters.")).toBeVisible();
    await page.getByRole("link", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(rows).toHaveCount(2);
  });
});
