import js from "@eslint/js";

const browserGlobals = {
  document: "readonly",
  window: "readonly",
  navigator: "readonly",
  performance: "readonly",
  crypto: "readonly",
  File: "readonly",
  URL: "readonly",
};

const nodeGlobals = {
  process: "readonly",
  Buffer: "readonly",
  structuredClone: "readonly",
  queueMicrotask: "readonly",
  URL: "readonly",
  Response: "readonly",
  localStorage: "readonly",
  document: "readonly",
  window: "readonly",
  getComputedStyle: "readonly",
  navigator: "readonly",
  Storage: "readonly",
  DOMException: "readonly",
  performance: "readonly",
  fetch: "readonly",
  caches: "readonly",
  PointerEvent: "readonly",
};

export default [
  {
    ignores: [
      "archive/**",
      "dist/**",
      "node_modules/**",
      "test-results/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["src/**/*.js"],
    languageOptions: { globals: browserGlobals },
  },
  {
    files: ["scripts/**/*.mjs", "*.config.js", "tests/**/*.{js,mjs}"],
    languageOptions: { globals: nodeGlobals },
  },
];
