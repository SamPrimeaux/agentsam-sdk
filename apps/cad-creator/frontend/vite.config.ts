import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    // CAD/robotics embeds modern WASM and authored destructuring. Avoid Vite's
    // legacy ES2020 downlevel transform of complex generated robotics chunks.
    build: {
      target: 'es2022',
      // Only the lazily loaded MuJoCo robotics runtime exceeds this: mujoco-js is
      // emscripten glue with the ~10 MB WASM inlined as base64, so it cannot be split
      // further and is fetched only when a robotics simulation starts. Every other
      // chunk stays far below 500 kB through the vendor splits below.
      chunkSizeWarningLimit: 11000,
      rollupOptions: {
        output: {
          // Split stable vendor families out of the app entry so app edits do not
          // invalidate the three.js/React bytes and each file stays cache-friendly.
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (/node_modules\/three\/build\/three\.core/.test(id)) return 'vendor-three-core';
            if (/node_modules\/three\/build\//.test(id)) return 'vendor-three-render';
            if (/node_modules\/(three|three-stdlib|three-mesh-bvh|@react-three)\//.test(id)) return 'vendor-three-addons';
            if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'vendor-react';
            if (/node_modules\/(lucide-react|@radix-ui|@floating-ui|react-remove-scroll|aria-hidden)\//.test(id)) return 'vendor-ui';
            return undefined;
          },
        },
      },
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: [
        // Exact root entrypoint override: preserve the published /occt subpath.
        // Bundle unreleased in-repo viewer features without publishing or
        // lying about the app's exact registry dependency pin.
        { find: /^@inneranimalmedia\/agentsam-3d-viewer$/, replacement: path.resolve(
          __dirname, '../../../packages/agentsam-3d-viewer/src/index.js'
        ) },
        { find: '@', replacement: path.resolve(__dirname, 'src') },
      ],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      // Local preview uses the same path as the production Worker. Vite proxies
      // the public R2 model bytes server-side, so browser CORS is not required.
      proxy: {
        '/cad-creator/assets/chess/baroque/': {
          target: 'https://assets.inneranimalmedia.com',
          changeOrigin: true,
          secure: true,
          rewrite: (url: string) => url.replace(
            '/cad-creator/assets/chess/baroque/', '/glb/chess/baroque/'
          ),
        },
      },
    },
  };
});
