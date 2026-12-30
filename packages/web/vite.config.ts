import { defineConfig, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";

const SERVER_URL = process.env.MYON_SERVER_URL || "http://127.0.0.1:4820";
const DEV_PORT = 5180;
const targetOrigin = new URL(SERVER_URL).origin;

function viteOrigins(port: number) {
  const hosts = ["127.0.0.1", "localhost", "[::1]"];
  return new Set(hosts.map((host) => new URL(`http://${host}:${port}`).origin));
}

export default defineConfig(() => {
  // Keep the allowlist local to this dev server. Vite preview can inherit server.proxy.
  let origins = new Set<string>();
  const apiProxy: ProxyOptions = {
    target: SERVER_URL,
    changeOrigin: true,
    configure(proxy) {
      proxy.on("proxyReq", (proxyReq, req) => {
        const { origin, referer, "sec-fetch-site": site } = req.headers;
        if (site?.trim().toLowerCase() === "cross-site") return;

        // Preserve both headers if either supplied source is foreign.
        if (origin !== undefined && !origins.has(origin)) return;
        const refOrigin = referer?.match(/^http:\/\/[^/?#]+/)?.[0];
        if (referer !== undefined && (!refOrigin || !origins.has(refOrigin))) return;

        if (origin) proxyReq.setHeader("origin", targetOrigin);
        if (referer && refOrigin) {
          proxyReq.setHeader("referer", targetOrigin + referer.slice(refOrigin.length));
        }
      });
    },
  };

  return {
    plugins: [
      react(),
      {
        name: "myon-dev-origin",
        configureServer({ httpServer }) {
          origins = viteOrigins(DEV_PORT);
          httpServer?.once("listening", () => {
            const address = httpServer.address();
            if (address && typeof address !== "string") origins = viteOrigins(address.port);
          });
        },
      },
    ],
    server: {
      host: "127.0.0.1",
      port: DEV_PORT,
      proxy: {
        "/api": apiProxy,
        "/vault": {
          target: SERVER_URL,
          changeOrigin: true,
        },
        "/live": {
          target: SERVER_URL,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
    },
  };
});
