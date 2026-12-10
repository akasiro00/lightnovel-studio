import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { llmProxyPlugin } from './server/llm-proxy';
import { localStoragePlugin } from './server/local-storage';

export default defineConfig({
  plugins: [react(), llmProxyPlugin(), localStoragePlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
          if (/[\\/](dexie|minisearch|zod)[\\/]/.test(id)) return 'vendor-data';
          if (/[\\/]lucide-react[\\/]/.test(id)) return 'vendor-icons';
          return 'vendor';
        },
      },
    },
  },
  test: { setupFiles: ['./tests/setup.ts'] },
  server: { port: 3000, host: '127.0.0.1', strictPort: true },
  define: {
    'process.env.GEMINI_API_KEY': JSON.stringify(process.env.GEMINI_API_KEY)
  }
});
