import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { resetTabsForTest } from '../lib/tabs'

// В jsdom нет WebGL: 3D-объекты честно остаются постерами, без шума «Not implemented».
// Тесты, которым нужен «живой» контекст, подменяют getContext сами.
HTMLCanvasElement.prototype.getContext = (() => null) as never

export const server = setupServer()

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
  // кеш суперадмина (hk:sa), запомненная вкладка (hk:tab и модульная копия) не переживают тест
  localStorage.clear()
  sessionStorage.clear()
  resetTabsForTest()
})
afterAll(() => server.close())
