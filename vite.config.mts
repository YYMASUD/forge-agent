import { defineConfig } from "vite";

// Single offline bundle: the webview host whitelists these two assets.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  build: {
    target: "chrome120",
    outDir: "out/webview-ui",
    cssCodeSplit: false,
    emptyOutDir: true,
    rollupOptions: {
      input: "webview-ui/src/main.tsx",
      output: {
        format: "iife",
        inlineDynamicImports: true,
        entryFileNames: "sidebar.js",
        assetFileNames: "sidebar[extname]",
      },
    },
  },
});
