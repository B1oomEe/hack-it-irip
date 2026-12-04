import { type Draft, MAIN_STAGE } from './draft'
import { FORMAT_LABEL, formatMskLocal, formatRange } from './format'

/** Поля, которые заполняет ИИ при импорте по ссылке (порядок — макет `import-proto.html`). */
export type FillKey =
  | 'title' | 'organizer' | 'dates' | 'registration' | 'place' | 'prize' | 'team_size'
  | 'registration_url' | 'description' | 'stages' | 'cases'

export const FILL_FIELDS: { key: FillKey; label: string; draft: (keyof Draft)[] }[] = [
  { key: 'title', label: 'Название', draft: ['title'] },
  { key: 'organizer', label: 'Организатор', draft: ['organizer'] },
  { key: 'dates', label: 'Даты', draft: ['starts_on', 'ends_on'] },
  { key: 'registration', label: 'Регистрация до', draft: ['registration_closes_at'] },
  { key: 'place', label: 'Формат и место', draft: ['format', 'location'] },
  { key: 'prize', label: 'Призовой фонд', draft: ['prize'] },
  { key: 'team_size', label: 'Размер команды', draft: ['team_size'] },
  { key: 'registration_url', label: 'Ссылка регистрации', draft: ['registration_url'] },
  { key: 'description', label: 'Описание', draft: ['description'] },
  { key: 'stages', label: 'Этапы и дела', draft: ['stages'] },
  { key: 'cases', label: 'Кейсы', draft: ['cases'] },
]

/** Ключи черновика, которые размечаются «✦ ИИ» / «вручную» (остальные — Сайт, Теги, … — без метки). */
export const FILL_DRAFT_KEYS: ReadonlySet<keyof Draft> = new Set(FILL_FIELDS.flatMap((f) => f.draft))

function present(d: Draft, k: keyof Draft): boolean {
  if (k === 'stages') {
    // один пустой «Основной этап» — заготовка (`_with_stage`), а не находка ИИ
    return (d.stages ?? []).some((s) => s.title !== MAIN_STAGE || (s.events ?? []).length > 0)
  }
  const v = d[k]
  if (Array.isArray(v)) return v.length > 0
  return typeof v === 'string' ? v.trim() !== '' : v != null
}

/** Ключи FILL_FIELDS, пришедшие непустыми в черновике: метка «✦ ИИ» = поле пришло от ИИ. */
export function aiFilledKeys(d: Draft): Set<keyof Draft> {
  return new Set([...FILL_DRAFT_KEYS].filter((k) => present(d, k)))
}

/** N в «ИИ заполнил N полей из M»: поле заполнено, если заполнен любой его ключ. */
export function filledCount(keys: ReadonlySet<keyof Draft>): number {
  return FILL_FIELDS.filter((f) => f.draft.some((k) => keys.has(k))).length
}

export type FillValue =
  | { kind: 'text'; text: string }
  | { kind: 'long'; text: string }
  | { kind: 'list'; items: { title: string; note: string }[] }

const text = (s: string | null | undefined): FillValue | null => (s && s.trim() ? { kind: 'text', text: s.trim() } : null)

/** Что показать в поле заготовки при заполнении; null — ИИ не нашёл. */
export function fillValue(key: FillKey, d: Draft): FillValue | null {
  switch (key) {
    case 'dates':
      return text(formatRange(d.starts_on, d.ends_on))
    case 'registration':
      return text(d.registration_closes_at ? formatMskLocal(d.registration_closes_at) : '')
    case 'place':
      return text([d.format ? FORMAT_LABEL[d.format] : '', d.location].filter((s) => s && s.trim()).join(' · '))
    case 'description':
      return d.description.trim() ? { kind: 'long', text: d.description.trim() } : null
    case 'stages': {
      if (!present(d, 'stages')) return null
      return {
        kind: 'list',
        items: (d.stages ?? []).map((s) => ({
          title: s.title,
          note: formatRange(s.starts_on, s.ends_on) || (s.events ?? []).map((e) => e.title).join(', '),
        })),
      }
    }
    case 'cases': {
      const cases = d.cases ?? []
      if (!cases.length) return null
      return { kind: 'list', items: cases.map((c) => ({ title: c.title, note: c.track ?? '' })) }
    }
    default:
      return text(d[key])
  }
}

/* Длительности анимации заполнения (мс). Печать идёт тиками по TYPE_MS_PER_CHAR: на коротком
   тексте — по символу, длинный печатается кусками, чтобы поле занимало не больше TYPE_MAX_TICKS тиков. */
export const TYPE_MS_PER_CHAR = 22
export const TYPE_MAX_TICKS = 18
/** Подсветка поля до начала печати. */
export const FIELD_LEAD_MS = 120
/** Пауза после поля, до следующего. */
export const FIELD_PAUSE_MS = 90
/** Описание проявляется, а не печатается. */
export const LONG_FADE_MS = 300
/** Этапы и кейсы выпадают списком: задержка между пунктами. */
export const LIST_STAGGER_MS = 120
/** Пунктов списка, которые анимируются (остальные — сразу). */
export const LIST_ANIMATED = 6

/** Опрос задачи и таймаут (от старта по `Date.now()`), после которого считаем её зависшей. */
export const POLL_MS = 700
export const IMPORT_TIMEOUT_MS = 90_000

export function typeTicks(s: string): number {
  return Math.min(s.length, TYPE_MAX_TICKS)
}

/** Сколько длится показ значения поля (без подсветки и паузы). */
export function valueDuration(v: FillValue | null): number {
  if (!v) return 0
  if (v.kind === 'text') return typeTicks(v.text) * TYPE_MS_PER_CHAR
  if (v.kind === 'long') return LONG_FADE_MS
  return Math.min(v.items.length, LIST_ANIMATED) * LIST_STAGGER_MS + LONG_FADE_MS
}

/** Сколько символов показано после `tick` тиков печати. */
export function typedChars(s: string, tick: number): number {
  const ticks = typeTicks(s)
  return tick >= ticks ? s.length : Math.ceil((s.length * tick) / ticks)
}

/** `prefers-reduced-motion` в момент вызова (без кеша motion: настройку могли поменять). */
export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
