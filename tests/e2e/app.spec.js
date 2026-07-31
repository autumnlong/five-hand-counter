import fs from "node:fs/promises";

import { expect, test } from "@playwright/test";

const STORAGE_KEY = "five-hand-counter:state:v1";
const RECOVERY_PREFIX = "five-hand-counter:recovery:v1:";

function uuid(number) {
  return `10000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
}

function snapshotForCount(completedHands, options = {}) {
  const startMs = Date.UTC(2026, 6, 31, 0, 0, 0);
  const at = (index) => new Date(startMs + index * 1000).toISOString();
  const events = [{
    eventId: uuid(options.idBase ?? 2),
    type: "session_start",
    occurredAt: at(0),
    beforeCompletedHands: 0,
    afterCompletedHands: 0,
  }];
  for (let index = 0; index < completedHands; index += 1) {
    events.push({
      eventId: uuid((options.idBase ?? 2) + index + 1),
      type: "advance",
      occurredAt: at(index + 1),
      beforeCompletedHands: index,
      afterCompletedHands: index + 1,
    });
  }
  const updatedAt = events.at(-1).occurredAt;
  return {
    schemaVersion: 1,
    appVersion: "1.0.0",
    savedAt: updatedAt,
    settings: { soundEnabled: false },
    activeSession: {
      id: uuid(options.sessionId ?? 1),
      startedAt: at(0),
      updatedAt,
      endedAt: null,
      endReason: null,
      completedHands,
      events,
    },
    archivedSessions: [],
  };
}

async function installSnapshot(page, snapshot) {
  await page.evaluate(({ key, raw }) => {
    localStorage.setItem(key, raw);
    localStorage.removeItem(`${key}:last-good`);
  }, { key: STORAGE_KEY, raw: JSON.stringify(snapshot) });
  await page.reload();
}

async function elementRects(page) {
  return page.evaluate(() => Object.fromEntries(
    ["m-ring", "advance-button", "z-marker"].map((id) => {
      const rect = document.querySelector(`#${id}`).getBoundingClientRect();
      return [id, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }];
    }),
  ));
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("starts as formal v1 with a stable mobile-first counter", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "五把计数器" })).toBeVisible();
  await expect(page.getByText("当前第 1 个五把组 · 第 1 把")).toBeVisible();
  await expect(page.getByRole("img", { name: "M 提示" })).toBeVisible();
  await expect(page.getByRole("button", { name: "撤回一把已完成计数" })).toBeDisabled();
  await expect(page.getByText("DEMO", { exact: true })).toHaveCount(0);
  const presentation = await page.evaluate(() => ({
    body: getComputedStyle(document.body).backgroundColor,
    button: getComputedStyle(document.querySelector("#advance-button")).backgroundColor,
    accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
  }));
  expect(presentation).toEqual({
    body: "rgb(231, 232, 230)",
    button: "rgb(10, 13, 18)",
    accent: "#ff4405",
    overflowX: 0,
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(231, 232, 230)");
});

test("advances once, blocks repeats, ignores drags and supports keyboard", async ({ page }) => {
  const button = page.locator("#advance-button");
  await button.click();
  await button.click();
  await expect(page.locator("#completed-label")).toHaveText("已完成 1 把");

  await page.waitForTimeout(410);
  const box = await button.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 30);
  await page.mouse.up();
  await expect(page.locator("#completed-label")).toHaveText("已完成 1 把");

  await page.evaluate(() => {
    const target = document.querySelector("#advance-button");
    target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
    target.click();
  });
  await expect(page.locator("#completed-label")).toHaveText("已完成 1 把");

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#completed-label")).toHaveText("已完成 2 把");
  await page.waitForTimeout(410);
  await page.locator("#undo-button").click();
  await expect(page.locator("#completed-label")).toHaveText("已完成 1 把");
  await page.reload();
  await expect(page.locator("#completed-label")).toHaveText("已完成 1 把");
});

test("keeps M, button and Z geometry fixed at hands 1, 16, 99, 100 and 101", async ({ page }) => {
  const states = [
    { count: 0, slot: "1", m: true, z: false },
    { count: 15, slot: "1", m: false, z: true },
    { count: 98, slot: "4", m: false, z: false },
    { count: 99, slot: "5", m: true, z: true },
    { count: 100, slot: "1", m: true, z: false },
  ];
  let baseline = null;
  for (const state of states) {
    await installSnapshot(page, snapshotForCount(state.count));
    await expect(page.locator("#slot-number")).toHaveText(state.slot);
    await expect(page.locator("#m-ring")).toHaveClass(state.m ? /is-visible/ : /m-ring/);
    if (!state.m) await expect(page.locator("#m-ring")).not.toHaveClass(/is-visible/);
    if (state.z) await expect(page.locator("#z-marker")).toHaveClass(/is-visible/);
    else await expect(page.locator("#z-marker")).not.toHaveClass(/is-visible/);
    const current = await elementRects(page);
    baseline ??= current;
    for (const id of Object.keys(baseline)) {
      for (const key of ["x", "y", "width", "height"]) {
        expect(Math.abs(current[id][key] - baseline[id][key])).toBeLessThanOrEqual(1);
      }
    }
    const overflow = await page.evaluate(() => ({
      x: document.documentElement.scrollWidth - window.innerWidth,
      y: document.documentElement.scrollHeight - window.innerHeight,
    }));
    expect(overflow.x).toBe(0);
    expect(overflow.y).toBeLessThanOrEqual(0);
  }
});

test("exports current JSON and CSV and shows active plus archived history", async ({ page }) => {
  await page.locator("#advance-button").click();
  await page.locator("#settings-button").click();
  await expect(page.locator("#history-list .history-session")).toHaveCount(1);
  await expect(page.locator("#history-list .history-list li")).toHaveCount(2);

  const jsonDownload = page.waitForEvent("download");
  await page.locator("#export-json-button").click();
  const json = await jsonDownload;
  const jsonText = await fs.readFile(await json.path(), "utf8");
  const parsed = JSON.parse(jsonText);
  const buildMetadata = await page.evaluate(() => (
    fetch("./build-meta.json", { cache: "no-store" }).then((response) => response.json())
  ));
  expect(parsed.exportFormatVersion).toBe(1);
  expect(parsed.appVersion).toBe(buildMetadata.appVersion);
  expect(parsed.activeSession.completedHands).toBe(1);
  expect(Object.hasOwn(parsed, "savedAt")).toBe(false);
  expect(jsonText.endsWith("\n")).toBe(true);

  const csvDownload = page.waitForEvent("download");
  await page.locator("#export-csv-button").click();
  const csv = await csvDownload;
  const csvBuffer = await fs.readFile(await csv.path());
  const csvText = csvBuffer.toString("utf8");
  expect([...csvBuffer.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(csvText).toContain("sessionId,sessionStartedAt,sessionEndedAt");
  expect(csvText.endsWith("\r\n")).toBe(true);

  await page.locator("#new-session-button").click();
  await page.locator("#cancel-new-session").click();
  await expect(page.locator("#new-session-dialog")).not.toBeVisible();
  await page.waitForTimeout(410);
  await page.locator("#new-session-button").click();
  await page.locator("#confirm-new-session").click();
  await expect(page.locator("#completed-label")).toHaveText("已完成 0 把");
  await page.locator("#settings-button").click();
  await expect(page.locator("#history-list .history-session")).toHaveCount(2);
  await expect(page.locator("#history-list summary").first()).toContainText("当前场次");
});

test("keeps in-memory count on save failure and retries the complete state", async ({ page }) => {
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    let failOnce = true;
    window.restoreStorageSetItem = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function patchedSetItem(storageKey, value) {
      if (storageKey === key && failOnce) {
        failOnce = false;
        throw new DOMException("quota", "QuotaExceededError");
      }
      return original.call(this, storageKey, value);
    };
  }, STORAGE_KEY);
  await page.locator("#advance-button").click();
  await expect(page.locator("#completed-label")).toHaveText("已完成 1 把");
  await expect(page.locator("#save-status")).toContainText("未保存");
  await page.evaluate(() => window.restoreStorageSetItem());
  await page.locator("#settings-button").click();
  await expect(page.locator("#retry-save-button")).toBeVisible();
  await page.waitForTimeout(410);
  await page.locator("#retry-save-button").click();
  await expect(page.locator("#settings-save-status")).toContainText("已保存");
  await page.reload();
  await expect(page.locator("#completed-label")).toHaveText("已完成 1 把");
});

test("protects bad data, downloads it, then quarantines before reset", async ({ page }) => {
  await page.evaluate((key) => localStorage.setItem(key, "{broken-json"), STORAGE_KEY);
  await page.reload();
  await expect(page.getByRole("heading", { name: "本地数据无法安全读取" })).toBeVisible();
  await expect(page.getByText("应用没有自动清零，也没有覆盖原数据。")).toBeVisible();

  const protectedDownload = page.waitForEvent("download");
  await page.locator("#download-protected-button").click();
  const downloaded = await protectedDownload;
  expect(await fs.readFile(await downloaded.path(), "utf8")).toBe("{broken-json");

  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#reset-protected-button").click();
  await expect(page.locator("#completed-label")).toHaveText("已完成 0 把");
  const recoveryKeys = await page.evaluate((prefix) => (
    Object.keys(localStorage).filter((key) => key.startsWith(prefix))
  ), RECOVERY_PREFIX);
  expect(recoveryKeys).toHaveLength(1);
});

test("only restores a strictly valid isolated snapshot after confirmation", async ({ page }) => {
  const current = snapshotForCount(2, { sessionId: 200, idBase: 210 });
  const target = snapshotForCount(0, { sessionId: 300, idBase: 310 });
  await page.evaluate(({ key, currentRaw, recoveryKey, targetRaw }) => {
    localStorage.setItem(key, currentRaw);
    localStorage.setItem(recoveryKey, targetRaw);
  }, {
    key: STORAGE_KEY,
    currentRaw: JSON.stringify(current),
    recoveryKey: `${RECOVERY_PREFIX}20260731T000001Z--valid-target`,
    targetRaw: JSON.stringify(target),
  });
  await page.reload();
  await expect(page.locator("#completed-label")).toHaveText("已完成 2 把");
  await page.locator("#settings-button").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('#recovery-list [data-recovery-action="restore"]').click();
  await expect(page.locator("#completed-label")).toHaveText("已完成 0 把");
});

test("freezes a second tab after another tab writes", async ({ page, context }) => {
  const second = await context.newPage();
  await second.goto("/");
  await expect(second.locator("#completed-label")).toHaveText("已完成 0 把");
  await page.locator("#advance-button").click();
  await expect(second.locator("#save-status")).toContainText("另一页面已修改");
  await expect(second.locator("#advance-button")).toBeDisabled();
  await second.locator("#settings-button").click();
  await expect(second.locator("#sound-toggle")).toBeDisabled();
  await expect(second.locator("#new-session-button")).toBeDisabled();
  await second.close();
});

test("rejects unknown schema and unknown events without silently clearing", async ({ page }) => {
  const unsupported = snapshotForCount(0);
  unsupported.schemaVersion = 2;
  await installSnapshot(page, unsupported);
  await expect(page.locator("#protection-reason")).toHaveText("UNSUPPORTED_SCHEMA");

  const unknownEvent = snapshotForCount(0);
  unknownEvent.activeSession.events[0].type = "unknown";
  await installSnapshot(page, unknownEvent);
  await expect(page.locator("#protection-reason")).toHaveText("INVALID_SNAPSHOT");
});

test("updates visible counter state synchronously within 100ms", async ({ page }) => {
  const duration = await page.evaluate(() => {
    const start = performance.now();
    document.querySelector("#advance-button").click();
    const label = document.querySelector("#completed-label").textContent;
    return { elapsed: performance.now() - start, label };
  });
  expect(duration.label).toBe("已完成 1 把");
  expect(duration.elapsed).toBeLessThanOrEqual(100);
});

test("becomes ready only with the verified worker and survives an offline reload", async ({ page, context }) => {
  await expect(page.locator("#offline-status")).toHaveText("离线已就绪", { timeout: 8000 });
  const handshake = await page.evaluate(async () => {
    const meta = await fetch("./build-meta.json").then((response) => response.json());
    const names = await caches.keys();
    return { meta, names, controlled: Boolean(navigator.serviceWorker.controller) };
  });
  expect(handshake.controlled).toBe(true);
  expect(handshake.names).toContain(`five-hand-counter-shell-${handshake.meta.buildId}`);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "五把计数器" })).toBeVisible();
  await expect(page.locator("#completed-label")).toHaveText("已完成 0 把");
  await context.setOffline(false);
});

test("prepares the verified offline shell again from settings", async ({ page }) => {
  await expect(page.locator("#offline-status")).toHaveText("离线已就绪", { timeout: 8000 });
  await page.locator("#settings-button").click();
  await expect(page.locator("#prepare-offline-button")).toHaveText("重新准备离线");
  await page.locator("#prepare-offline-button").click();
  await expect(page.locator("#settings-message")).toHaveText("离线内容已准备完成。", {
    timeout: 12000,
  });
  await expect(page.locator("#settings-offline-status")).toHaveText("离线已就绪");
});
