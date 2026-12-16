import { useEffect, useMemo, useRef, useState } from 'react'
import { isDemo } from '../demo/session'
import type { Scene3D } from '../three/env'
import { ACCENT_HEX, getScheme, onSchemeChange } from '../theme'

type Kind = 'stopwatch' | 'medals'
type SceneOpts = { accentHex: string; onLost: () => void } & Record<string, unknown>
type Factory = (canvas: HTMLCanvasElement, opts: SceneOpts) => Scene3D

const POSTERS: Record<Kind, string[]> = {
  stopwatch: ['/3d/stopwatch.png'],
  medals: ['/3d/medal-1.png', '/3d/medal-2.png', '/3d/medal-3.png'],
}

/** Ленивые сцены: `three` попадает только в эти чанки. Нет загрузчика — только постер. */
const LOADERS: Partial<Record<Kind, () => Promise<Factory>>> = {
  stopwatch: () => import('../three/stopwatch').then((m) => (canvas, opts) => m.createStopwatch(canvas, opts)),
  medals: () =>
    import('../three/medals').then(
      (m) => (canvas, opts) => m.createMedals(canvas, opts as SceneOpts & { counts: Record<1 | 2 | 3, number> }),
    ),
}

function shallowEqual(a?: Record<string, unknown>, b?: Record<string, unknown>): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => Object.is(a[k], b[k]))
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function hasWebGL(): boolean {
  try {
    const probe = document.createElement('canvas')
    const ctx = (probe.getContext('webgl2') ?? probe.getContext('webgl')) as WebGLRenderingContext | null
    if (!ctx) return false
    // WebGL может работать на CPU и задерживать даже прокрутку списка дел. В браузерном
    // демо в этом случае оставляем штатные постеры. Данные рендерера никуда не отправляем.
    const info = isDemo && ctx.getExtension?.('WEBGL_debug_renderer_info')
    const software = info && /swiftshader|llvmpipe|softpipe|software rasterizer|basic render driver/i
      .test(ctx.getParameter(info.UNMASKED_RENDERER_WEBGL))
    // Пробный контекст сразу отдаём: iOS ограничивает число живых WebGL-контекстов.
    ctx.getExtension?.('WEBGL_lose_context')?.loseContext()
    return !software
  } catch {
    return false
  }
}

/**
 * 3D-объект с постером: сначала статичная картинка, поверх — канвас после загрузки чанка сцены.
 * При prefers-reduced-motion или без WebGL остаётся только постер. Рендер стоит вне экрана
 * и при скрытой вкладке. Постеров может быть несколько — они делят ширину поровну
 * (медали: три колонки, сцена ставит медали по их центрам); `dimmed[i]` приглушает i-й постер.
 * Без `label` объект декоративный (aria-hidden) — подписи даёт владелец.
 * Смена `scene` (по поверхностному сравнению) уходит в `update` живой сцены без пересоздания контекста.
 */
export default function Object3D({
  kind,
  label,
  className,
  scene,
  dimmed,
}: {
  kind: Kind
  label?: string
  className?: string
  scene?: Record<string, unknown>
  dimmed?: readonly boolean[]
}) {
  const live = useMemo(() => Boolean(LOADERS[kind]) && !prefersReducedMotion() && hasWebGL(), [kind])
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  // Сменился kind — новая сцена: снова постер и новая попытка, прошлый провал не в счёт.
  const [shownKind, setShownKind] = useState(kind)
  if (shownKind !== kind) {
    setShownKind(kind)
    setFailed(false)
    setReady(false)
  }
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const instanceRef = useRef<Scene3D | null>(null)
  // Параметры сцены читаются при её создании; эффект объявлен раньше основного и успевает обновить ref.
  // Поздние изменения живая сцена получает через update.
  const sceneOpts = useRef(scene)
  useEffect(() => {
    if (shallowEqual(sceneOpts.current, scene)) return
    sceneOpts.current = scene
    if (scene) instanceRef.current?.update?.(scene)
  })

  useEffect(() => {
    const canvas = canvasRef.current
    const load = LOADERS[kind]
    if (!live || !canvas || !load) return

    let instance: Scene3D | null = null
    const setInstance = (next: Scene3D | null) => {
      instance = next
      instanceRef.current = next
    }
    let cancelled = false
    let lost = false
    let offscreen = false
    const sync = () => instance?.setPaused(offscreen || document.visibilityState === 'hidden')

    // Контекст потерян (iOS, Telegram ушёл в фон): освобождаем сцену и возвращаем постер.
    const onLost = () => {
      if (cancelled) return
      lost = true
      instance?.dispose()
      setInstance(null)
      setReady(false)
      setFailed(true)
    }

    load()
      .then((factory) => {
        if (cancelled) return
        const created = factory(canvas, { ...sceneOpts.current, accentHex: ACCENT_HEX[getScheme()], onLost })
        if (lost) {
          created.dispose()
          return
        }
        setInstance(created)
        sync()
        setReady(true)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        console.warn('3D-сцена недоступна, остаётся постер', e)
        setFailed(true)
      })

    const io =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(([entry]) => {
            offscreen = !entry.isIntersecting
            sync()
          })
        : null
    io?.observe(canvas)
    document.addEventListener('visibilitychange', sync)
    const unsubscribe = onSchemeChange((s) => instance?.setAccent?.(ACCENT_HEX[s]))

    return () => {
      cancelled = true
      io?.disconnect()
      document.removeEventListener('visibilitychange', sync)
      unsubscribe()
      instance?.dispose()
      setInstance(null)
    }
  }, [kind, live])

  const showCanvas = live && !failed
  const hidePoster = showCanvas && ready

  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }

  return (
    <div {...a11y} className={`relative ${className ?? ''}`}>
      <div aria-hidden="true" className="absolute inset-0 flex">
        {POSTERS[kind].map((src, i) => (
          <div key={src} className="relative h-full min-w-0 flex-1">
            <span aria-hidden="true" className="contact-shadow" />
            <img
              src={src}
              alt=""
              aria-hidden="true"
              draggable={false}
              className={`relative size-full object-contain transition-opacity duration-(--dur-short) ${dimmed?.[i] ? 'grayscale' : ''}`}
              style={{ opacity: hidePoster ? 0 : dimmed?.[i] ? 0.45 : 1 }}
            />
          </div>
        ))}
      </div>
      {showCanvas && <canvas key={kind} ref={canvasRef} aria-hidden="true" className="absolute inset-0 size-full" />}
    </div>
  )
}
