import { defineConfig } from "vite";

import { generateServiceWorker } from "./scripts/generate-service-worker.mjs";

export default defineConfig({
  base: "./",
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
  plugins: [
    {
      name: "five-hand-counter-service-worker",
      apply: "build",
      async closeBundle() {
        await generateServiceWorker();
      },
    },
  ],
});
