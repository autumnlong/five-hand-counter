import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("@axe has no serious or critical violations on counter and settings", async ({ page }) => {
  await page.goto("/");
  const counter = await new AxeBuilder({ page }).analyze();
  expect(counter.violations.filter((item) => (
    item.impact === "serious" || item.impact === "critical"
  ))).toEqual([]);

  await page.locator("#settings-button").click();
  const settings = await new AxeBuilder({ page }).analyze();
  expect(settings.violations.filter((item) => (
    item.impact === "serious" || item.impact === "critical"
  ))).toEqual([]);
});
