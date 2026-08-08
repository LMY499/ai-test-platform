import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5273,
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: true },
      '/screenshots': { target: 'http://localhost:8787', changeOrigin: true },
    },
  },
});
