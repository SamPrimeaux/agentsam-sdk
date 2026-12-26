import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base: "/",
  // IAMScene is source-linked in the SDK workspace. Resolve its Ajv import
  // against the consuming app so an isolated SamSketch install can bundle it.
  resolve: {
    alias: { ajv: fileURLToPath(new URL("./node_modules/ajv", import.meta.url)) },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // three.js is the bulk of the editor. Split its core/renderer/addon halves (and the
        // scene validator) into stable vendor chunks so each file stays well under 500 kB.
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules\/three\/build\/three\.core/.test(id)) return "vendor-three-core";
          if (/node_modules\/three\/build\//.test(id)) return "vendor-three-render";
          if (/node_modules\/three\//.test(id)) return "vendor-three-addons";
          if (/node_modules\/(ajv|fast-uri|fast-deep-equal|json-schema-traverse)\//.test(id)) return "vendor-scene-validation";
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4340,
    strictPort: true,
  },
});
