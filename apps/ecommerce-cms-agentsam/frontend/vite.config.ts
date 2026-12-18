import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { renderHostAdminAssets } from "../scripts/host-assets.mjs";

function hostAdminAssetsPlugin(command: string) {
  return {
    name: "ecommerce-host-admin-assets",
    transformIndexHtml: {
      order: "post" as const,
      handler(html: string) {
        // Vite dev serves these host-owned assets through the configured proxy.
        // Production injection happens after build-assets has assembled /admin.
        return command === "serve" ? renderHostAdminAssets(html) : html;
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [react(), hostAdminAssetsPlugin(command)],
  resolve: {
    // Local file packages are symlinked into this app. Keep their logical
    // node_modules location so peer dependencies resolve to the app runtime.
    preserveSymlinks: true,
    dedupe: ["react", "react-dom"],
  },
  // Hashed bundles live here; public routes are /admin/analytics/* (Worker SPA fallback)
  base: command === "serve" ? "/" : "/admin/_spa/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    proxy: {
      "/api": "http://localhost:8787",
      "/admin/css": "http://localhost:8787",
      "/admin/js": "http://localhost:8787",
      "/admin/analytics/assets": "http://localhost:8787",
    },
  },
}));
