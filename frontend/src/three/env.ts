import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

/** Живая 3D-сцена на канвасе: пауза рендера и освобождение GPU-ресурсов. */
export type Scene3D = {
  setPaused(p: boolean): void
  dispose(): void
  /** Перекраска акцента при смене схемы (необязательно для сцены). */
  setAccent?(hex: string): void
  /** Новые параметры сцены (`scene` у Object3D) без пересоздания WebGL-контекста. */
  update?(opts: Record<string, unknown>): void
}

export type Stage = {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  render(): void
  loop(tick: (t: number, dt: number) => void): void
  setPaused(p: boolean): void
  dispose(): void
}

/**
 * Рендерер с прозрачным фоном, ACES, sRGB и окружением RoomEnvironment через PMREM.
 * Размер канваса отслеживается ResizeObserver; dispose освобождает рендерер, PMREM,
 * геометрии и материалы сцены. Потеря WebGL-контекста (iOS сбрасывает его, когда Telegram
 * уходит в фон) останавливает цикл и вызывает `onLost` — владелец возвращает постер.
 */
export function createStage(
  canvas: HTMLCanvasElement,
  opts: { fov?: number; z?: number; onLost?: () => void } = {},
): Stage {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.setClearColor(0x000000, 0)

  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const envTarget = pmrem.fromScene(room, 0.04)
  scene.environment = envTarget.texture
  room.dispose()
  pmrem.dispose()

  const camera = new THREE.PerspectiveCamera(opts.fov ?? 30, 1, 0.1, 50)
  camera.position.set(0, 0, opts.z ?? 6.2)

  const render = () => renderer.render(scene, camera)

  let tickFn: ((t: number, dt: number) => void) | null = null
  let raf = 0
  let last = 0
  let paused = false
  let disposed = false

  const resize = () => {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h) return
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  resize()
  // Пока цикл стоит (пауза или статичный кадр), после ресайза перерисовываем вручную.
  const ro =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          resize()
          if (!disposed && !lost && (paused || !tickFn)) render()
        })
      : null
  ro?.observe(canvas)

  let lost = false
  const onContextLost = (e: Event) => {
    e.preventDefault()
    lost = true
    cancelAnimationFrame(raf)
    raf = 0
    opts.onLost?.()
  }
  canvas.addEventListener('webglcontextlost', onContextLost)

  const frame = (t: number) => {
    raf = 0
    if (paused || disposed || lost || !tickFn) return
    const dt = last ? Math.min(0.033, (t - last) / 1000) : 0
    last = t
    tickFn(t, dt)
    render()
    raf = requestAnimationFrame(frame)
  }
  const start = () => {
    if (!raf && !paused && !disposed && !lost && tickFn) {
      last = 0
      raf = requestAnimationFrame(frame)
    }
  }

  return {
    scene,
    camera,
    render,
    loop(tick) {
      tickFn = tick
      start()
    },
    setPaused(p) {
      paused = p
      if (p) {
        cancelAnimationFrame(raf)
        raf = 0
      } else start()
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(raf)
      ro?.disconnect()
      canvas.removeEventListener('webglcontextlost', onContextLost)
      const geometries = new Set<THREE.BufferGeometry>()
      const materials = new Set<THREE.Material>()
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          geometries.add(o.geometry)
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m)
        }
      })
      geometries.forEach((g) => g.dispose())
      materials.forEach((m) => m.dispose())
      envTarget.dispose()
      scene.environment = null
      renderer.dispose()
      // iOS ограничивает число живых WebGL-контекстов — отдаём контекст сразу, не дожидаясь GC.
      if (!lost) renderer.forceContextLoss()
    },
  }
}
