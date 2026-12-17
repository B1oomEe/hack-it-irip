/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const contract = resolve(import.meta.dirname, '../contracts/sdo-openapi.yaml')
const fileName = 'sdo/docs/openapi.yaml'

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'sdo-contract',
    configureServer(server) {
      server.middlewares.use('/' + fileName, (_req, res) => {
        res.setHeader('Content-Type', 'application/yaml; charset=utf-8')
        res.end(readFileSync(contract))
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source: readFileSync(contract) })
    },
  }],
  build: {
    rolldownOptions: {
      input: ['index.html', 'sdo/index.html', 'sdo/docs/index.html'],
    },
  },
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
