import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { assertGitHubPagesPaths } from "../../scripts/assert-github-pages-paths.mjs";

const temporaryDirectories = [];
const BUILD_ID = "0".repeat(64);

async function fixture(indexHtml = [
  '<link rel="manifest" href="./manifest.webmanifest">',
  '<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png">',
  '<script type="module" src="./assets/app.js"></script>',
].join("\n")) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "five-hand-pages-"));
  temporaryDirectories.push(directory);
  await mkdir(path.join(directory, "assets"), { recursive: true });
  await mkdir(path.join(directory, "icons"), { recursive: true });
  await Promise.all([
    writeFile(path.join(directory, "index.html"), indexHtml),
    writeFile(path.join(directory, "manifest.webmanifest"), JSON.stringify({
      start_url: "./",
      scope: "./",
      icons: [{ src: "./icons/icon-192.png" }],
    })),
    writeFile(path.join(directory, "build-meta.json"), JSON.stringify({ buildId: BUILD_ID })),
    writeFile(path.join(directory, "sw.js"), [
      'const RESOURCES = [{"url": "./index.html"}, {"url": "./manifest.webmanifest"},',
      '{"url": "./icons/apple-touch-icon.png"}, {"url": "./icons/icon-192.png"},',
      '{"url": "./assets/app.js"}];',
    ].join("\n")),
    writeFile(path.join(directory, "assets", "app.js"), "export {};\n"),
    writeFile(path.join(directory, "icons", "apple-touch-icon.png"), "icon"),
    writeFile(path.join(directory, "icons", "icon-192.png"), "icon"),
  ]);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

describe("GitHub Pages subpath asset contract", () => {
  test("accepts a complete build whose public URLs are relative to the repository path", async () => {
    const directory = await fixture();

    await expect(assertGitHubPagesPaths(directory)).resolves.toEqual({
      buildId: BUILD_ID,
      resources: [
        "./index.html",
        "./manifest.webmanifest",
        "./icons/apple-touch-icon.png",
        "./icons/icon-192.png",
        "./assets/app.js",
      ],
    });
  });

  test("rejects root-relative HTML resources that would escape a GitHub Pages repository path", async () => {
    const directory = await fixture([
      '<link rel="manifest" href="/manifest.webmanifest">',
      '<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png">',
    ].join("\n"));

    await expect(assertGitHubPagesPaths(directory)).rejects.toThrow(
      "index.html must reference the manifest and Apple icon with ./ URLs",
    );
  });
});
