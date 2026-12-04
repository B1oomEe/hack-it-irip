import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { haptic } from '../lib/haptics'
import { createStage, type Scene3D } from './env'

/** Поза покоя: лёгкий разворот вправо, без наклона. */
const REST_Y = -0.35
/** Сдвиг пальца, после которого отпускание считается вращением (px). */
const DRAG_SLOP = 6

/**
 * Секундомер из макета: хромовый безель-тор, белый циферблат с 60 делениями (нулевое — акцентом),
 * красная секундная стрелка по реальным секундам, стеклянный купол, головка и боковая кнопка.
 * Палец крутит объект с инерцией, отпустил — пружиной в позу покоя.
 * `still` — один кадр в позе покоя без анимации и ввода (для постера).
 * `onLost` — WebGL-контекст потерян, цикл уже остановлен.
 */
export function createStopwatch(
  canvas: HTMLCanvasElement,
  opts: { accentHex: string; still?: boolean; onLost?: () => void },
): Scene3D {
  const stage = createStage(canvas, { fov: 30, z: 6.2, onLost: opts.onLost })
  const { scene } = stage

  const key = new THREE.DirectionalLight(0xffffff, 2.2)
  key.position.set(-3, 4, 5)
  scene.add(key)

  const chrome = new THREE.MeshPhysicalMaterial({
    color: 0xe9ecf2,
    metalness: 1,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  })
  const dark = new THREE.MeshPhysicalMaterial({ color: 0x15171c, metalness: 0.6, roughness: 0.25, clearcoat: 1 })
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    transmission: 1,
    roughness: 0.02,
    thickness: 0.25,
    ior: 1.45,
    transparent: true,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    specularIntensity: 1,
    envMapIntensity: 1.4,
  })
  const face = new THREE.MeshPhysicalMaterial({ color: 0xf3f4f7, roughness: 0.42, metalness: 0, clearcoat: 0.4 })
  const red = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color().setStyle(opts.accentHex),
    roughness: 0.3,
    metalness: 0.2,
    clearcoat: 1,
  })

  const watch = new THREE.Group()
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.Mesh(geometry, material)
    watch.add(mesh)
    return mesh
  }

  add(new THREE.TorusGeometry(1, 0.15, 64, 160), chrome)

  const dial = add(new THREE.CylinderGeometry(0.9, 0.9, 0.06, 128), face)
  dial.rotation.x = Math.PI / 2
  dial.position.z = -0.08

  // Деления: геометрии большого и малого делений общие на все 60 мешей.
  const bigTick = new THREE.BoxGeometry(0.035, 0.14, 0.02)
  const smallTick = new THREE.BoxGeometry(0.016, 0.06, 0.02)
  for (let i = 0; i < 60; i++) {
    const big = i % 5 === 0
    const m = add(big ? bigTick : smallTick, i === 0 ? red : dark)
    const a = (i / 60) * Math.PI * 2
    const rr = big ? 0.72 : 0.76
    m.position.set(Math.sin(a) * rr, Math.cos(a) * rr, -0.035)
    m.rotation.z = -a
  }

  // Купол — сплюснутая полусфера с пропусканием света.
  const lens = add(new THREE.SphereGeometry(0.92, 96, 48, 0, Math.PI * 2, 0, Math.PI / 2), glass)
  lens.rotation.x = Math.PI / 2
  lens.scale.set(1, 0.28, 1)

  const crown = add(new THREE.CylinderGeometry(0.13, 0.13, 0.28, 48), chrome)
  crown.position.y = 1.28
  const cap = add(new THREE.CylinderGeometry(0.2, 0.2, 0.12, 48), chrome)
  cap.position.y = 1.46
  const btn = add(new THREE.CylinderGeometry(0.08, 0.08, 0.2, 32), chrome)
  btn.position.set(0.78, 0.86, 0)
  btn.rotation.z = -Math.PI / 4

  const handGeometry = new RoundedBoxGeometry(0.05, 0.78, 0.03, 4, 0.012)
  handGeometry.translate(0, 0.28, 0)
  const hand = add(handGeometry, red)
  hand.position.z = 0.02

  const hub = add(new THREE.CylinderGeometry(0.06, 0.06, 0.06, 32), chrome)
  hub.rotation.x = Math.PI / 2
  hub.position.z = 0.05

  scene.add(watch)

  const setSecond = (s: number) => {
    hand.rotation.z = -((s % 60) / 60) * Math.PI * 2
  }

  let paused = false
  const setAccent = (hex: string) => {
    red.color.setStyle(hex)
    if (paused || opts.still) stage.render()
  }

  if (opts.still) {
    watch.rotation.set(0, REST_Y, 0)
    setSecond(0)
    stage.render()
    return {
      setPaused() {},
      setAccent,
      dispose: () => stage.dispose(),
    }
  }

  // Инерция от пальца + пружина к позе покоя (коэффициенты из макета).
  let rx = 0
  let ry = -0.5
  let vx = 0
  let vy = 0
  const tx = 0
  let ty = REST_Y
  let drag: { x: number; y: number; moved: number } | null = null

  canvas.style.touchAction = 'pan-y'
  canvas.style.cursor = 'grab'
  const onDown = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY, moved: 0 }
    try {
      canvas.setPointerCapture(e.pointerId)
    } catch {
      /* указатель уже отпущен */
    }
    canvas.style.cursor = 'grabbing'
  }
  const onMove = (e: PointerEvent) => {
    if (!drag) return
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    drag = { x: e.clientX, y: e.clientY, moved: drag.moved + Math.abs(dx) + Math.abs(dy) }
    vy += dx * 0.012
    vx += dy * 0.008
  }
  const onUp = () => {
    if (drag && drag.moved > DRAG_SLOP) haptic.release()
    drag = null
    canvas.style.cursor = 'grab'
  }
  const onCancel = () => {
    drag = null
    canvas.style.cursor = 'grab'
  }
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onCancel)

  const tick = (t: number, dt: number) => {
    vy += -(ry - ty) * 14 * dt
    vx += -(rx - tx) * 14 * dt
    vy *= Math.pow(0.18, dt)
    vx *= Math.pow(0.18, dt)
    ry += vy
    rx += vx
    ty = REST_Y + Math.sin(t / 2600) * 0.18
    watch.rotation.set(rx, ry, 0)
    watch.position.y = Math.sin(t / 1400) * 0.06
    setSecond(Math.floor(Date.now() / 1000))
  }

  // Первый кадр сразу, чтобы постер можно было прятать без пустого канваса.
  tick(performance.now(), 0)
  stage.render()
  stage.loop(tick)

  return {
    setPaused(p) {
      paused = p
      stage.setPaused(p)
    },
    setAccent,
    dispose() {
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onCancel)
      stage.dispose()
    },
  }
}
