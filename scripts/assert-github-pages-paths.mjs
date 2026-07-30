import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_DIST_DIRECTORY = path.resolve(path.dirname(SCRIPT_PATH), "..", "dist");

function relativeUrl(value, label) {
  if (typeof value !== "string" || !value.startsWith("./")) {
    throw new Error(`${label} must use a ./ relative URL`);
  }
  if (value.includes("\\")) {
    throw new Error(`${label} must not contain a backslash`);
  }
  return value;
}

function htmlAssetUrls(html) {
  return [...html.matchAll(/\b(?:href|src)="([^"]+)"/gu)]
    .map((match) => match[1])
    .filter((url) => !url.startsWith("http://") && !url.startsWith("https://"));
}

function workerResourceUrls(worker) {
  return [...worker.matchAll(/"url":\s*"([^"]+)"/gu)].map((match) => match[1]);
}

export async function assertGitHubPagesPaths(distDirectory = DEFAULT_DIST_DIRECTORY) {
  const indexPath = path.join(distDirectory, "index.html");
  const manifestPath = path.join(distDirectory, "manifest.webmanifest");
  const workerPath = path.join(distDirectory, "sw.js");
  const metadataPath = path.join(distDirectory, "build-meta.json");
  const [indexHtml, manifestText, workerText, metadataText] = await Promise.all([
    readFile(indexPath, "utf8"),
    readFile(manifestPath, "utf8"),
    readFile(workerPath, "utf8"),
    readFile(metadataPath, "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  const metadata = JSON.parse(metadataText);
  const urls = htmlAssetUrls(indexHtml);

  if (!urls.includes("./manifest.webmanifest") || !urls.includes("./icons/apple-touch-icon.png")) {
    throw new Error("index.html must reference the manifest and Apple icon with ./ URLs");
  }
  for (const url of urls) relativeUrl(url, `index.html asset ${url}`);
  if (manifest.start_url !== "./" || manifest.scope !== "./") {
    throw new Error("manifest start_url and scope must both be ./");
  }
  for (const icon of manifest.icons ?? []) relativeUrl(icon.src, "manifest icon");
  if (typeof metadata.buildId !== "string" || !/^[a-f0-9]{64}$/u.test(metadata.buildId)) {
    throw new Error("build-meta.json must contain a SHA-256 buildId");
  }
  const resources = workerResourceUrls(workerText);
  if (resources.length === 0) throw new Error("sw.js must include a resource list");
  for (const url of resources) {
    relativeUrl(url, `service worker resource ${url}`);
    const relativePath = decodeURIComponent(url.slice(2));
    await access(path.join(distDirectory, relativePath));
  }
  return Object.freeze({ buildId: metadata.buildId, resources: Object.freeze(resources) });
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  assertGitHubPagesPaths()
    .then(({ buildId, resources }) => {
      process.stdout.write(`GitHub Pages path check passed for ${buildId} (${resources.length} resources).\n`);
    })
    .catch((error) => {
      process.stderr.write(`${error.stack ?? error}\n`);
      process.exitCode = 1;
    });
}
