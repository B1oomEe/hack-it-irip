// Dev-страница постеров (poster.html): один кадр сцены в позе покоя на прозрачном фоне, без анимации.
// scripts/render_posters.py ждёт body[data-ready="1"] и снимает канвас в frontend/public/3d/<kind>.png.
import { ACCENT_HEX } from './theme'

type Still = (canvas: HTMLCanvasElement) => Promise<unknown>

const SCENES: Record<string, Still> = {
  stopwatch: async (canvas) => {
    const { createStopwatch } = await import('./three/stopwatch')
    return createStopwatch(canvas, { accentHex: ACCENT_HEX.light, still: true })
  },
  ...Object.fromEntries(
    ([1, 2, 3] as const).map((place) => [
      `medal-${place}`,
      async (canvas: HTMLCanvasElement) => {
        const { createMedals } = await import('./three/medals')
        // Постер — медаль «с блеском»; у count = 0 его приглушает CSS.
        return createMedals(canvas, { counts: { 1: 1, 2: 1, 3: 1 }, only: place, still: true })
      },
    ]),
  ),
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

async function main() {
  const kind = new URLSearchParams(location.search).get('kind') ?? 'stopwatch'
  const scene = SCENES[kind]
  if (!scene) throw new Error(`Неизвестный kind: ${kind}`)
  const canvas = document.getElementById('stage') as HTMLCanvasElement
  await scene(canvas)
  // Кадр уже отрисован синхронно; ждём, пока композитор его покажет.
  await nextFrame()
  await nextFrame()
  document.body.dataset.ready = '1'
}

main().catch((e: unknown) => {
  console.error(e)
  document.body.dataset.error = String(e)
})
