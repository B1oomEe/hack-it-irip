import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { LazyMotion } from 'motion/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.tsx'
import '@fontsource-variable/onest'
import './index.css'
import { RETRY_DELAY_MS, shouldRetry } from './lib/api.ts'
import { haptic } from './lib/haptics.ts'
import { loadFeatures } from './lib/motionLoader.ts'
import { initTheme } from './theme.ts'

initTheme()
const queryClient = new QueryClient({
  mutationCache: new MutationCache({ onError: () => haptic.error() }),
  // один повтор и только при сбое сети или сервера: 4xx — сразу ошибка, скелетон не висит
  defaultOptions: { queries: { retry: shouldRetry, retryDelay: RETRY_DELAY_MS } },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LazyMotion features={loadFeatures} strict>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </LazyMotion>
    </QueryClientProvider>
  </StrictMode>,
)
