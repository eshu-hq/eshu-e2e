import { defineConfig } from "vite";

// Console dev-server config for the live Auth/MCP E2E runners
// (e2e/authE2EDevServer.ts launches Vite with this config and points
// ESHU_DEV_PROXY_TARGET at the E2E stack's API port). This repo does not
// carry the console UI: for a live browser run, set ESHU_CONSOLE_ROOT to a
// console checkout (its index.html + src are served) or point
// ESHU_E2E_VITE_CONFIG at that checkout's own vite.config.ts. The proxy
// below mirrors the upstream console config so /eshu-api reaches the stack.
const proxyTarget = process.env.ESHU_DEV_PROXY_TARGET?.trim() || "http://127.0.0.1:8080";
const consoleRoot = process.env.ESHU_CONSOLE_ROOT?.trim() || undefined;

export default defineConfig({
  root: consoleRoot,
  server: {
    proxy: {
      "/eshu-api": {
        rewrite: (path) => path.replace(/^\/eshu-api/, ""),
        target: proxyTarget,
      },
    },
  },
});
