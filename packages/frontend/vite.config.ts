import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { thirdPartyLicenses } from './vite-plugins/thirdPartyLicenses';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export default defineConfig({
  plugins: [react(), tailwindcss(), thirdPartyLicenses()],
  // Shown in Settings → About.
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  server: {
    // Loopback by default: the dev server must not be reachable from the network
    // unless asked (e.g. DEV_HOST=0.0.0.0 to test from a phone on the LAN).
    host: process.env.DEV_HOST || 'localhost',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
