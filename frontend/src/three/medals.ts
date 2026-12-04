import * as THREE from 'three'
import { haptic } from '../lib/haptics'
import { createStage, type Scene3D } from './env'
import { MEDAL_COLORS } from '../lib/medals'

export type Place = 1 | 2 | 3
export type MedalCounts = Record<Place, number>

const PLACES: Place[] = [1, 2, 3]
/** Цвета металла — данные материала WebGL, не CSS. */
const COLORS = MEDAL_COLORS

/** Длиннофокусная камера: медали по краям почти без перспективы, как на постерах. */
const FOV = 12
const CAM_Z = 14
const HALF_H = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * CAM_Z
/** Доля стороны ячейки, которую занимает диаметр медали (и на постере, и вживую). */
const FILL = 0.78
/** Поза покоя: лёгкий разворот, чтобы металл поймал блик. */
const REST_X = 0.14
const REST_Y = -0.32
/** Сдвиг пальца, после которого отпускание — свайп, а не тап (px). */
const DRAG_SLOP = 6
/** Пружина к фасу: момент −K·sin(угол от фаса), устойчиво только лицом к камере. */
const K = 34
/** Быстрая медаль крутится почти свободно, медленная — гасится и встаёт к фасу. */
const SPIN_DAMP = 1.2
const SETTLE_DAMP = 5
const SETTLE_SPEED = 6
/** Тап — толчок раскрутки (рад/с); свайп — рад на пиксель. */
const TAP_SPIN = 15
const DRAG_GAIN = 0.022

/**
 * Цифры места контуром (высота 1, центр в нуле), без шрифтов: обводка толщиной ~0.17,
 * дуги через absarc. Направление обхода ExtrudeGeometry выправляет сама.
 */
function digitShape(place: Place): THREE.Shape {
  const s = new THREE.Shape()
  const rad = THREE.MathUtils.degToRad
  if (place === 1) {
    s.moveTo(-0.24, -0.5)
    s.lineTo(0.3, -0.5)
    s.lineTo(0.3, -0.35)
    s.lineTo(0.12, -0.35)
    s.lineTo(0.12, 0.5)
    s.lineTo(-0.02, 0.5)
    s.lineTo(-0.24, 0.33)
    s.lineTo(-0.24, 0.16)
    s.lineTo(-0.05, 0.29)
    s.lineTo(-0.05, -0.35)
    s.lineTo(-0.24, -0.35)
    s.closePath()
    return s
  }
  if (place === 2) {
    const cy = 0.21
    const R = 0.29
    const r = 0.12
    s.moveTo(R * Math.cos(rad(165)), cy + R * Math.sin(rad(165)))
    s.absarc(0, cy, R, rad(165), rad(-40), true)
    s.lineTo(-0.08, -0.35)
    s.lineTo(0.3, -0.35)
    s.lineTo(0.3, -0.5)
    s.lineTo(-0.29, -0.5)
    s.lineTo(-0.29, -0.36)
    s.lineTo(r * Math.cos(rad(-40)), cy + r * Math.sin(rad(-40)))
    s.absarc(0, cy, r, rad(-40), rad(165), false)
    s.closePath()
    return s
  }
  // «3»: две чаши, сходящиеся в средней перемычке толщиной 0.16.
  const uy = 0.225
  const uR = 0.275
  const ur = 0.115
  const ly = -0.195
  const lR = 0.305
  const lr = 0.145
  // Точка, где внешние дуги чаш сходятся справа.
  const d = uy - ly
  const a = (d * d + uR * uR - lR * lR) / (2 * d)
  const nx = Math.sqrt(uR * uR - a * a)
  const ny = uy - a
  const upperNotch = Math.atan2(ny - uy, nx)
  const lowerNotch = Math.atan2(ny - ly, nx)
  s.moveTo(uR * Math.cos(rad(150)), uy + uR * Math.sin(rad(150)))
  s.absarc(0, uy, uR, rad(150), upperNotch, true)
  s.absarc(0, ly, lR, lowerNotch, rad(-150), true)
  s.lineTo(lr * Math.cos(rad(-150)), ly + lr * Math.sin(rad(-150)))
  s.absarc(0, ly, lr, rad(-150), rad(90), false)
  s.lineTo(-0.07, ly + lr)
  s.lineTo(-0.07, uy - ur)
  s.lineTo(0, uy - ur)
  s.absarc(0, uy, ur, rad(-90), rad(150), false)
  s.closePath()
  return s
}

type Look = { roughness: number; metalness: number; clearcoat: number }
/** count = 0 — матовая и тусклая, без блеска; иначе поле «под сатин», рельеф полированный. */
function looks(count: number): { field: Look; relief: Look } {
  if (count === 0) {
    const dull = { roughness: 0.65, metalness: 0.4, clearcoat: 0 }
    return { field: dull, relief: dull }
  }
  return {
    field: { roughness: 0.5, metalness: 1, clearcoat: 0 },
    relief: { roughness: 0.3, metalness: 1, clearcoat: 0.6 },
  }
}

type Medal = {
  place: Place
  /** Внешняя группа: позиция, масштаб и разворот к камере. */
  mount: THREE.Group
  /** Внутренняя группа: вращение медали. */
  body: THREE.Group
  field: THREE.MeshPhysicalMaterial
  relief: THREE.MeshPhysicalMaterial
  rx: number
  ry: number
  vy: number
  sway: boolean
}

/**
 * Три медали в ряд одной сценой (один WebGL-контекст на экран): металлический диск r=1 толщиной
 * .16 с фаской, бортик и рельефная цифра места с обеих сторон. Медали стоят по центрам трёх равных
 * колонок канваса и занимают ту же долю ячейки, что и на постерах. Тап/свайп по медали (raycast)
 * раскручивает её по Y с инерцией, затем пружина возвращает её к фасу; `haptic.release()` на отпускании.
 * `only` — одна медаль по центру (постер), `still` — один кадр в позе покоя без анимации и ввода.
 */
export function createMedals(
  canvas: HTMLCanvasElement,
  opts: { counts: MedalCounts; only?: Place; still?: boolean; onLost?: () => void },
): Scene3D {
  const stage = createStage(canvas, { fov: FOV, z: CAM_Z, onLost: opts.onLost })
  const { scene, camera } = stage

  const key = new THREE.DirectionalLight(0xffffff, 2.4)
  key.position.set(-3, 4, 6)
  scene.add(key)

  // Диск: окружность с фаской; передняя и задняя грани на z = ±0.08.
  const bevel = 0.04
  const circle = new THREE.Shape().absarc(0, 0, 1 - bevel, 0, Math.PI * 2, false)
  const disc = new THREE.ExtrudeGeometry(circle, {
    depth: 0.1,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 96,
  })
  disc.translate(0, 0, -0.05)
  const rim = new THREE.TorusGeometry(0.86, 0.035, 16, 128)

  const shown = opts.only ? [opts.only] : PLACES
  const medals: Medal[] = shown.map((place) => {
    const field = new THREE.MeshPhysicalMaterial()
    const relief = new THREE.MeshPhysicalMaterial({ clearcoatRoughness: 0.1 })
    const digit = new THREE.ExtrudeGeometry(digitShape(place), {
      depth: 0.05,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.012,
      bevelSegments: 2,
      curveSegments: 24,
    })
    digit.scale(1.1, 1.1, 1)
    // «3» шире справа — центруем на глаз.
    if (place === 3) digit.translate(-0.022, 0, 0)

    const body = new THREE.Group()
    body.add(new THREE.Mesh(disc, field))
    for (const side of [1, -1]) {
      const ring = new THREE.Mesh(rim, relief)
      ring.position.z = 0.08 * side
      body.add(ring)
      const num = new THREE.Mesh(digit, relief)
      num.position.z = 0.08 * side
      // Сзади цифра читается правильно, когда медаль развернута.
      if (side < 0) num.rotation.y = Math.PI
      body.add(num)
    }
    const mount = new THREE.Group()
    mount.add(body)
    scene.add(mount)
    return { place, mount, body, field, relief, rx: REST_X, ry: REST_Y, vy: 0, sway: false }
  })

  const hsl = { h: 0, s: 0, l: 0 }
  const applyCounts = (counts: MedalCounts) => {
    for (const m of medals) {
      const n = counts[m.place] ?? 0
      const look = looks(n)
      Object.assign(m.field, look.field)
      Object.assign(m.relief, look.relief)
      // Пустое место — тусклый, почти серый металл, как приглушённый постер.
      // Рельеф чуть темнее поля: у матовой медали цифру держит не блик, а тон.
      const base = new THREE.Color(COLORS[m.place]).getHSL(hsl)
      if (n === 0) {
        m.field.color.setHSL(base.h, base.s * 0.25, base.l * 0.42)
        m.relief.color.setHSL(base.h, base.s * 0.25, base.l * 0.3)
      } else {
        m.field.color.set(COLORS[m.place])
        m.relief.color.set(COLORS[m.place])
      }
      m.sway = n > 0
    }
  }
  applyCounts(opts.counts)

  // Раскладка по колонкам канваса; пересчитывается каждый кадр (дёшево, ловит ресайз).
  const layout = () => {
    const w = canvas.clientWidth || 1
    const h = canvas.clientHeight || 1
    const unit = (2 * HALF_H) / h
    const cols = medals.length
    const cell = w / cols
    const side = Math.min(cell, h)
    const scale = FILL * HALF_H * (side / h)
    medals.forEach((m, i) => {
      const x = (i - (cols - 1) / 2) * cell * unit
      m.mount.position.set(x, 0, 0)
      m.mount.scale.setScalar(scale)
      // Разворот к камере: боковые медали смотрят на зрителя, как на своих постерах.
      m.mount.rotation.y = Math.atan2(-x, CAM_Z)
    })
  }
  const pose = () => {
    for (const m of medals) m.body.rotation.set(m.rx, m.ry, 0)
  }

  let paused = false
  if (opts.still) {
    layout()
    pose()
    stage.render()
    return {
      setPaused() {},
      update() {},
      dispose: () => stage.dispose(),
    }
  }

  // Raycast по медалям; промах — ближайшая медаль своей колонки, чтобы тап мимо диска не терялся.
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const pick = (e: PointerEvent): Medal | null => {
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
    raycaster.setFromCamera(ndc, camera)
    const hit = raycaster.intersectObjects(
      medals.map((m) => m.mount),
      true,
    )[0]
    if (hit) return medals.find((m) => m.mount === hit.object.parent?.parent) ?? null
    const col = Math.floor(((e.clientX - rect.left) / rect.width) * medals.length)
    return medals[Math.min(medals.length - 1, Math.max(0, col))] ?? null
  }

  let drag: { medal: Medal; x: number; t: number; moved: number } | null = null
  canvas.style.touchAction = 'pan-y'
  canvas.style.cursor = 'grab'
  const onDown = (e: PointerEvent) => {
    const medal = pick(e)
    if (!medal) return
    drag = { medal, x: e.clientX, t: e.timeStamp, moved: 0 }
    medal.vy = 0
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
    const dt = Math.max(1, e.timeStamp - drag.t) / 1000
    drag.medal.ry += dx * DRAG_GAIN
    // Скорость пальца сглаженно — на отпускании медаль крутится дальше по инерции.
    drag.medal.vy = drag.medal.vy * 0.5 + ((dx * DRAG_GAIN) / dt) * 0.5
    drag.x = e.clientX
    drag.t = e.timeStamp
    drag.moved += Math.abs(dx)
  }
  const onUp = () => {
    if (!drag) return
    if (drag.moved <= DRAG_SLOP) drag.medal.vy += TAP_SPIN
    haptic.release()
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
    layout()
    medals.forEach((m, i) => {
      if (drag?.medal === m) return
      const target = REST_Y + (m.sway ? Math.sin(t / 2600 + i * 1.7) * 0.14 : 0)
      // sin-пружина: быстрая медаль проходит фасы, затухая, встаёт лицом (rest + 2πk).
      const damp = Math.abs(m.vy) > SETTLE_SPEED ? SPIN_DAMP : SETTLE_DAMP
      m.vy += (-K * Math.sin(m.ry - target) - damp * m.vy) * dt
      m.ry += m.vy * dt
      // Не копим обороты: держим угол рядом с фасом.
      if (Math.abs(m.ry - REST_Y) > Math.PI * 4) m.ry -= Math.sign(m.ry - REST_Y) * Math.PI * 2
    })
    pose()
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
    update(next) {
      const counts = (next as { counts?: MedalCounts }).counts
      if (!counts) return
      applyCounts(counts)
      if (paused) stage.render()
    },
    dispose() {
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onCancel)
      stage.dispose()
    },
  }
}
