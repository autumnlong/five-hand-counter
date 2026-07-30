import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_PATH = fileURLToPath(import.meta.url);
const DEFAULT_PROJECT_ROOT = path.resolve(path.dirname(MODULE_PATH), "..");
const CACHE_PREFIX = "five-hand-counter-shell-";
const GENERATED_FILES = new Set(["build-meta.json", "sw.js"]);
const SYSTEM_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compareUrls(left, right) {
  if (left.url < right.url) {
    return -1;
  }
  if (left.url > right.url) {
    return 1;
  }
  return 0;
}

function resourceUrl(relativePath) {
  const segments = relativePath.split(path.sep).map((segment) => encodeURIComponent(segment));
  return `./${segments.join("/")}`;
}

function shouldExclude(relativePath) {
  const segments = relativePath.split(path.sep);
  const basename = segments.at(-1);
  return segments.some((segment) => segment.startsWith("."))
    || SYSTEM_FILES.has(basename)
    || GENERATED_FILES.has(relativePath)
    || relativePath.endsWith(".map");
}

async function walkFiles(directory, relativeDirectory = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const relativePath = relativeDirectory
      ? path.join(relativeDirectory, entry.name)
      : entry.name;
    if (shouldExclude(relativePath)) {
      continue;
    }

    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkFiles(absolutePath, relativePath));
    } else if (entry.isFile()) {
      files.push({ absolutePath, relativePath });
    }
  }

  return files;
}

export function computeBuildId(resources, appVersion) {
  if (typeof appVersion !== "string" || appVersion.length === 0) {
    throw new Error("appVersion must be a non-empty string");
  }
  const canonicalList = [...resources]
    .sort(compareUrls)
    .map(({ url, hash }) => `${url}\0${hash}\n`)
    .join("");
  return sha256(`appVersion\0${appVersion}\n${canonicalList}`);
}

export async function collectResources(distDirectory) {
  const files = await walkFiles(distDirectory);
  const resources = await Promise.all(files.map(async ({ absolutePath, relativePath }) => {
    const bytes = await readFile(absolutePath);
    return {
      url: resourceUrl(relativePath),
      hash: sha256(bytes),
    };
  }));
  return resources.sort(compareUrls);
}

function renderServiceWorker({ buildId, resources }) {
  const serializedResources = JSON.stringify(resources, null, 2);
  return `const BUILD_ID = ${JSON.stringify(buildId)};
const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};
const CACHE_NAME = CACHE_PREFIX + BUILD_ID;
const RESOURCES = Object.freeze(${serializedResources});
const RESOURCE_BY_URL = new Map(
  RESOURCES.map((entry) => [new URL(entry.url, self.registration.scope).href, entry]),
);
const INDEX_URL = new URL("./index.html", self.registration.scope).href;

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function responseHash(response) {
  const bytes = await response.clone().arrayBuffer();
  return toHex(await crypto.subtle.digest("SHA-256", bytes));
}

async function responseMatches(response, expectedHash) {
  return Boolean(response) && response.ok && await responseHash(response) === expectedHash;
}

let repairInProgress = null;

function absoluteResourceUrl(entry) {
  return new URL(entry.url, self.registration.scope).href;
}

function temporaryCacheName() {
  const entropy = new Uint32Array(2);
  crypto.getRandomValues(entropy);
  return CACHE_NAME + "-staging-" + entropy[0].toString(16) + entropy[1].toString(16);
}

async function verifyCache(cacheName) {
  if (!await caches.has(cacheName)) {
    return false;
  }
  const cache = await caches.open(cacheName);
  for (const entry of RESOURCES) {
    const absoluteUrl = absoluteResourceUrl(entry);
    const response = await cache.match(absoluteUrl);
    if (!await responseMatches(response, entry.hash)) {
      return false;
    }
  }
  return true;
}

async function verifyCurrentCache() {
  return verifyCache(CACHE_NAME);
}

async function downloadResource(entry) {
  const absoluteUrl = absoluteResourceUrl(entry);
  const response = await fetch(absoluteUrl, {
    cache: "reload",
    credentials: "same-origin",
  });
  if (!await responseMatches(response, entry.hash)) {
    throw new Error("PWA_RESOURCE_MISMATCH: " + entry.url);
  }
  return { absoluteUrl, response };
}

async function buildTemporaryCache(cacheName) {
  await caches.delete(cacheName);
  const cache = await caches.open(cacheName);
  try {
    for (const entry of RESOURCES) {
      const { absoluteUrl, response } = await downloadResource(entry);
      await cache.put(absoluteUrl, response.clone());
    }
    if (!await verifyCache(cacheName)) {
      throw new Error("PWA_STAGING_VERIFY_FAILED");
    }
  } catch (error) {
    await caches.delete(cacheName);
    throw error;
  }
}

async function promoteTemporaryCache(cacheName) {
  if (!await verifyCache(cacheName)) {
    throw new Error("PWA_STAGING_VERIFY_FAILED");
  }

  const stagingCache = await caches.open(cacheName);
  const currentCache = await caches.open(CACHE_NAME);
  for (const entry of RESOURCES) {
    const absoluteUrl = absoluteResourceUrl(entry);
    const response = await stagingCache.match(absoluteUrl);
    if (!await responseMatches(response, entry.hash)) {
      throw new Error("PWA_STAGING_VERIFY_FAILED");
    }
    // Each replacement has already passed the target build hash. A complete
    // current cache therefore remains complete even if a later put fails.
    await currentCache.put(absoluteUrl, response.clone());
  }
  if (!await verifyCurrentCache()) {
    throw new Error("PWA_CACHE_VERIFY_FAILED");
  }
}

function repairCache() {
  if (repairInProgress) {
    return repairInProgress;
  }

  repairInProgress = (async () => {
    const stagingName = temporaryCacheName();
    try {
      await buildTemporaryCache(stagingName);
      await promoteTemporaryCache(stagingName);
    } finally {
      try {
        await caches.delete(stagingName);
      } finally {
        repairInProgress = null;
      }
    }
  })();
  return repairInProgress;
}

async function installShell() {
  if (!await verifyCurrentCache()) {
    await repairCache();
  }
  if (!await verifyCurrentCache()) {
    throw new Error("PWA_CACHE_INCOMPLETE");
  }
}

async function activateShell() {
  if (!await verifyCurrentCache()) {
    throw new Error("PWA_CACHE_INCOMPLETE");
  }

  await self.clients.claim();
  const cacheNames = await caches.keys();
  await Promise.all(cacheNames
    .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
    .map((name) => caches.delete(name)));
}

function unavailableResponse() {
  return new Response("Offline shell unavailable", {
    status: 503,
    headers: { "Content-Type": "text/plain;charset=utf-8" },
  });
}

async function cachedResource(entry) {
  if (!await caches.has(CACHE_NAME)) {
    return null;
  }
  const cache = await caches.open(CACHE_NAME);
  const response = await cache.match(absoluteResourceUrl(entry));
  return await responseMatches(response, entry.hash) ? response : null;
}

async function resolveShellResource(entry) {
  const cached = await cachedResource(entry);
  if (cached) {
    return { response: cached, needsRepair: false };
  }
  try {
    const { response } = await downloadResource(entry);
    return { response, needsRepair: true };
  } catch {
    return { response: unavailableResponse(), needsRepair: true };
  }
}

function respondWithShellResource(event, entry) {
  const resolution = resolveShellResource(entry);
  event.respondWith(resolution.then(({ response }) => response));
  event.waitUntil?.(resolution.then(({ needsRepair }) => (
    needsRepair ? repairCache().catch(() => undefined) : undefined
  )));
}

function reply(event, message) {
  try {
    const replyPort = event.ports?.[0];
    if (replyPort) {
      replyPort.postMessage(message);
    } else {
      event.source?.postMessage(message);
    }
  } catch {
    // A page can close a timed-out MessagePort while the repair still finishes.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(installShell());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(activateShell());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") {
    return;
  }
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  if (event.request.mode === "navigate") {
    respondWithShellResource(event, RESOURCE_BY_URL.get(INDEX_URL));
    return;
  }
  const resource = RESOURCE_BY_URL.get(requestUrl.href);
  if (resource) {
    respondWithShellResource(event, resource);
    return;
  }
  event.respondWith(fetch(event.request));
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "VERIFY_CACHE") {
    event.waitUntil((async () => {
      let ready = false;
      try {
        ready = await verifyCurrentCache();
      } catch {
        ready = false;
      }
      reply(event, { type: "CACHE_STATUS", ready, buildId: BUILD_ID });
    })());
    return;
  }

  if (event.data?.type !== "REPAIR_CACHE") {
    return;
  }

  event.waitUntil((async () => {
    let ready = false;
    let error = null;
    try {
      if (event.data.buildId !== BUILD_ID) {
        throw new Error("BUILD_ID_MISMATCH");
      }
      await repairCache();
      ready = await verifyCurrentCache();
      if (!ready) {
        throw new Error("PWA_CACHE_INCOMPLETE");
      }
    } catch (cause) {
      error = cause?.message || "PWA_REPAIR_FAILED";
    }
    reply(event, { type: "CACHE_REPAIR_RESULT", ready, buildId: BUILD_ID, error });
  })());
});
`;
}

async function readAppVersion(projectRoot) {
  const packageText = await readFile(path.join(projectRoot, "package.json"), "utf8");
  const packageData = JSON.parse(packageText);
  if (typeof packageData.version !== "string" || packageData.version.length === 0) {
    throw new Error("package.json must contain a non-empty version");
  }
  return packageData.version;
}

export async function generateServiceWorker(options = {}) {
  const projectRoot = options.projectRoot ?? DEFAULT_PROJECT_ROOT;
  const distDirectory = options.distDirectory ?? path.join(projectRoot, "dist");
  const appVersion = options.appVersion ?? await readAppVersion(projectRoot);
  if (typeof appVersion !== "string" || appVersion.length === 0) {
    throw new Error("appVersion must be a non-empty string");
  }

  await rm(path.join(distDirectory, "build-meta.json"), { force: true });
  await rm(path.join(distDirectory, "sw.js"), { force: true });

  const shellResources = await collectResources(distDirectory);
  if (!shellResources.some(({ url }) => url === "./index.html")) {
    throw new Error("dist/index.html is required for the PWA shell");
  }

  // appVersion is part of the cache identity so a metadata-only release never
  // rewrites the cache serving an active older worker.
  const buildId = computeBuildId(shellResources, appVersion);
  const buildMetadata = { buildId, appVersion };
  const metadataText = `${JSON.stringify(buildMetadata, null, 2)}\n`;
  const metadataPath = path.join(distDirectory, "build-meta.json");
  await writeFile(metadataPath, metadataText, "utf8");

  const resources = [
    ...shellResources,
    { url: "./build-meta.json", hash: sha256(metadataText) },
  ].sort(compareUrls);
  const workerText = renderServiceWorker({ buildId, resources });
  await writeFile(path.join(distDirectory, "sw.js"), workerText, "utf8");

  return {
    appVersion,
    buildId,
    cacheName: CACHE_PREFIX + buildId,
    resources,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === MODULE_PATH) {
  generateServiceWorker()
    .then(({ buildId, resources }) => {
      process.stdout.write(`Generated service worker ${buildId} with ${resources.length} resources.\n`);
    })
    .catch((error) => {
      process.stderr.write(`${error.stack ?? error}\n`);
      process.exitCode = 1;
    });
}
