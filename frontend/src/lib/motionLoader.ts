import type { FeatureBundle } from 'motion/react'

/**
 * Загрузка ленивых фич motion с повторами и общий статус.
 * Отдельно от motionFeatures.ts: тот — сам ленивый чанк, статический импорт втянул бы его в главный.
 */
export type MotionStatus = 'loading' | 'ready' | 'failed'

let status: MotionStatus = 'loading'
const listeners = new Set<(s: MotionStatus) => void>()

export function motionStatus(): MotionStatus {
  return status
}

/** Подписка на смену статуса. Возвращает функцию отписки. */
export function onMotionStatus(cb: (s: MotionStatus) => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

function setStatus(s: MotionStatus): void {
  if (status === s) return
  status = s
  listeners.forEach((cb) => cb(s))
}

/** Паузы между попытками: всего попыток на одну больше. */
export const RETRY_DELAYS = [300, 1000]

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * Загрузчик для LazyMotion: до трёх попыток с паузами. Не вышло — статус 'failed'
 * (экраны без motion переходят на запасной вид) и отказ промиса.
 * Промис один на загрузчик: StrictMode зовёт его дважды, сеть — один раз.
 */
export function makeFeatureLoader(
  load: () => Promise<FeatureBundle>,
  delays: number[] = RETRY_DELAYS,
): () => Promise<FeatureBundle> {
  let pending: Promise<FeatureBundle> | null = null
  const attempt = async (): Promise<FeatureBundle> => {
    for (let i = 0; ; i++) {
      try {
        const features = await load()
        setStatus('ready')
        return features
      } catch (e) {
        console.warn(`Анимации не загрузились, попытка ${i + 1} из ${delays.length + 1}`, e)
        if (i >= delays.length) {
          setStatus('failed')
          throw e
        }
        await wait(delays[i])
      }
    }
  }
  return () => (pending ??= attempt())
}

export const loadFeatures = makeFeatureLoader(() => import('./motionFeatures').then((m) => m.default))
