/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '^/demo/api(?:/|[?]|$)': process.env.DEMO_DEV_UPSTREAM ?? 'http://127.0.0.1:8080',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
    // CSS в тестах не обрабатывается; исключение — сырой текст (?raw) для проверки токенов
    css: { include: [/\.css\?raw$/] },
  },
})
