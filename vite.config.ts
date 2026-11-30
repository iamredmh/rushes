import { defineConfig, type Plugin } from "vite";

/**
 * Fontsource's CSS lists each face as woff2 then woff. Every browser the desk supports takes woff2, so the woff copies
 * (about 260 KB) are left out of the bundle and the npm package (audit 2026-11-30).
 */
const woff2Only = (): Plugin => ({
  name: "rushes-woff2-only",
  enforce: "pre",
  transform(code, id) {
    if (!/@fontsource[\\/].*\.css$/.test(id)) return null;
    return code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, "");
  },
});

// The dashboard is plain Preact, bundled into web-dist/ and served by the Rushes server.
export default defineConfig({
  root: "web",
  base: "/",
  plugins: [woff2Only()],
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  build: { outDir: "../web-dist", emptyOutDir: true, assetsDir: "assets", sourcemap: false },
});
