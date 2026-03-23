// @ts-check
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

// https://astro.build/config
export default defineConfig({
  integrations: [react()],
  vite: {
    build: {
      // MapLibre GL bundles a full WebGL renderer; ~500 kB minified is expected
      chunkSizeWarningLimit: 1000,
    },
  },
});