import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(() => ({
  plugins: [react()],
  server: {
    proxy: { '/api': { target: 'http://127.0.0.1:6195', ws: true } },
  },
  // The preview build is shipped as one HTML file, so keep its code in a single chunk.
  build: process.env.VITE_DEMO === '1' ? { rolldownOptions: { output: { inlineDynamicImports: true } } } : {},
}));
