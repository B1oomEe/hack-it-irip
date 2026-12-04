import css from './index.css?raw'
import { TG_HEX } from './lib/telegram'

/** Тела всех блоков с заголовком `head` (по сбалансированным скобкам). */
function blocks(head: string): string[] {
  const out: string[] = []
  let from = 0
  for (;;) {
    const at = css.indexOf(`${head} {`, from)
    if (at < 0) return out
    const open = css.indexOf('{', at)
    let depth = 0
    let i = open
    for (; i < css.length; i++) {
      if (css[i] === '{') depth++
      else if (css[i] === '}' && --depth === 0) break
    }
    out.push(css.slice(open + 1, i))
    from = i
  }
}

/** Значение `--name` в блоках `head` (последнее объявление побеждает). */
function token(head: string, name: string): string | undefined {
  let value: string | undefined
  const re = new RegExp(`(?:^|[\\s;{])${name}:\\s*([^;]+);`, 'g')
  for (const body of blocks(head)) for (const m of body.matchAll(re)) value = m[1].trim()
  return value?.replace(/\s+/g, ' ')
}

const THEME = '@theme static'
const DARK = ':root[data-scheme="dark"]'

test('tokens_define_scale_and_action_colors', () => {
  const scale: Record<string, [string, string, string, string?]> = {
    display: ['34px', '1.1', '-0.04em', '800'],
    'title-1': ['28px', '1.15', '-0.035em', '800'],
    'title-2': ['22px', '1.2', '-0.03em', '800'],
    'title-3': ['20px', '1.25', '-0.02em', '700'],
    headline: ['17px', '1.3', '-0.01em', '600'],
    body: ['16px', '1.5', '0em', '400'],
    subhead: ['15px', '1.35', '0em', '400'],
    footnote: ['13px', '1.35', '0em', '500'],
  }
  for (const [step, [size, lh, ls, fw]] of Object.entries(scale)) {
    expect(token(THEME, `--text-${step}`), step).toBe(size)
    expect(token(THEME, `--text-${step}--line-height`), step).toBe(lh)
    expect(token(THEME, `--text-${step}--letter-spacing`), step).toBe(ls)
    expect(token(THEME, `--text-${step}--font-weight`), step).toBe(fw)
  }

  const light: Record<string, string> = {
    '--color-bg': 'oklch(96.4% 0.004 262)',
    '--color-surface': 'oklch(100% 0 0)',
    '--color-sheet': 'var(--color-bg)',
    '--color-rule': 'oklch(90% 0.004 262)',
    '--color-edge': 'oklch(16% 0.012 262 / 0.06)',
    '--color-fill': 'oklch(16% 0.012 262 / 0.06)',
    '--color-fill-press': 'oklch(16% 0.012 262 / 0.1)',
    '--color-thumb': 'oklch(100% 0 0)',
    '--color-action': 'oklch(57% 0.2 33)',
    '--color-action-ink': 'oklch(99% 0.005 33)',
    '--color-accent-text': 'oklch(52% 0.19 33)',
    '--color-accent-soft': 'oklch(64% 0.215 33 / 0.12)',
    '--radius-control': '14px',
  }
  for (const [name, v] of Object.entries(light)) expect(token(THEME, name), name).toBe(v)

  const dark: Record<string, string> = {
    '--color-bg': 'oklch(12% 0.008 262)',
    '--color-surface': 'oklch(20.5% 0.01 262)',
    '--color-sheet': 'oklch(16% 0.009 262)',
    '--color-rule': 'oklch(30% 0.01 262)',
    '--color-edge': 'oklch(100% 0 0 / 0.07)',
    '--color-fill': 'oklch(96% 0.004 262 / 0.09)',
    '--color-fill-press': 'oklch(96% 0.004 262 / 0.14)',
    '--color-thumb': 'oklch(34% 0.01 262)',
    '--color-action': 'oklch(58% 0.19 33)',
    '--color-action-ink': 'oklch(99% 0.005 33)',
    '--color-accent-text': 'oklch(74% 0.15 35)',
    '--color-accent-soft': 'oklch(68% 0.2 34 / 0.18)',
  }
  for (const [name, v] of Object.entries(dark)) expect(token(DARK, name), `dark ${name}`).toBe(v)
})

test('app_bottom_safe_area_in_root', () => {
  expect(token(':root', '--app-bottom')).toBe(
    'max(env(safe-area-inset-bottom), var(--tg-viewport-safe-area-inset-bottom, 0px))',
  )
})

test('tg_hex_bg_matches_new_background', () => {
  expect(TG_HEX.light).toEqual({ bg: '#f2f3f6', scrim: '#95979b' })
  expect(TG_HEX.dark).toEqual({ bg: '#050608', scrim: '#030405' })
})

test('dark_shadow_lift_is_edge_outline', () => {
  const lift = token(DARK, '--shadow-lift')
  expect(lift).toBe('0 0 0 1px var(--color-edge)')
  // контур, а не размытая тень
  expect(lift).not.toMatch(/\d+px\s+-?\d+px\s+oklch/)
})

test('hallmark_critique_names_new_rules', () => {
  const critique = css.split('\n').find((l) => l.startsWith('/* critique:'))
  expect(critique).toContain('выбор не красный')
  expect(critique).toContain('группы вместо карточек на строку')
  expect(critique).toContain('тёмная схема — контур вместо тени')
})

/** Относительная яркость WCAG цвета `oklch(L% C h)` (без альфы), через OKLab → линейный sRGB. */
function luminance(v: string): number {
  const m = v.match(/^oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)$/)
  if (!m) throw new Error(`не oklch: ${v}`)
  const L = Number(m[1]) / 100
  const C = Number(m[2])
  const h = (Number(m[3]) * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
  ].map((x) => Math.min(1, Math.max(0, x)))
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}

function contrast(fg: string, bg: string): number {
  const [x, y] = [luminance(fg), luminance(bg)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Значение токена с подстановкой `var(--x)` из того же блока (или светлой темы). */
function resolved(head: string, name: string): string {
  const v = token(head, name) ?? token(THEME, name)
  const ref = v?.match(/^var\((--[\w-]+)\)$/)
  return ref ? resolved(head, ref[1]) : (v as string)
}

test('band_accent_keeps_large_text_contrast_on_band', () => {
  // красные цифры отсчёта на полосе «Дел» — крупный текст: ≥ 3:1 к полосе в обеих схемах.
  // В тёмной полоса светлая, и `accent` (68% L) на ней даёт 2,7:1 — нужен свой оттенок.
  for (const head of [THEME, DARK]) {
    const fg = resolved(head, '--color-band-accent')
    const bg = resolved(head, '--color-band')
    expect(contrast(fg, bg), head).toBeGreaterThanOrEqual(3)
  }
})
