import { expect, test } from "@playwright/test";
import { HERMETIC_USERS } from "./hermetic-db";
import { sessionCookies } from "./session";

test.skip(
  process.env.E2E_HERMETIC_RUNNER !== "1" || process.env.BETA_MODE !== "on",
  "Requires the disposable closed-beta fixture."
);

test("refused account sees its beta status through reload and can sign out", async ({
  page,
  browser,
}) => {
  await page
    .context()
    .addCookies(await sessionCookies("demo", HERMETIC_USERS.ineligible));
  await page.goto("/api/agents");
  await expect(page).toHaveURL(/\/login\?beta=1$/);
  const heading = page.getByRole("heading", { name: "You’re signed in" });
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(
    page.getByText("This account doesn’t have beta access yet.")
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with GitHub" })
  ).toHaveCount(0);
  const denied = await page.request.get("/api/agents", { maxRedirects: 0 });
  expect(denied.status()).toBe(307);
  const signedOut = await browser.newPage({
    baseURL: new URL(page.url()).origin,
  });
  try {
    await signedOut.goto("/login?beta=1");
    await expect(
      signedOut.getByRole("button", { name: "Continue with GitHub" })
    ).toBeVisible();
    await expect(
      signedOut.getByRole("heading", { name: "You’re signed in" })
    ).toHaveCount(0);
  } finally {
    await signedOut.close();
  }
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("button", { name: "Continue with GitHub" })
  ).toBeVisible();
});

test("allowlisted account can enter the owner API", async ({ page }) => {
  await page
    .context()
    .addCookies(await sessionCookies("subscriber", HERMETIC_USERS.subscriberA));
  const response = await page.goto("/api/agents");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveURL(/\/api\/agents$/);
});
