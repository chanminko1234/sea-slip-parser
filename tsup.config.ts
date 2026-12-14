import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
    },
    format: ["esm"],
    target: "node20",
    dts: true,
    sourcemap: true,
    clean: true,
    splitting: false,
    outDir: "dist",
    external: ["sharp", "tesseract.js", "jsqr", "zod"],
  },
  {
    entry: {
      cli: "src/cli.ts",
    },
    format: ["esm"],
    target: "node20",
    dts: false,
    sourcemap: true,
    clean: false,
    splitting: false,
    outDir: "dist",
    banner: {
      js: "#!/usr/bin/env node",
    },
    external: ["sharp", "tesseract.js", "jsqr", "zod"],
  },
]);
