import { sdk } from './sdk'

/** Тот же импульс, что последний, в пределах этого окна — повтор одного жеста, а не новый. */
export const HAPTIC_DEDUP_MS = 80

type Kind = 'impact' | 'notify' | 'select'

// сравниваем только с последним импульсом: tap → tick → tap уходят все три
let last: { kind: Kind; style: string; t: number } | null = null

/** Забыть последний импульс — для тестов, чтобы соседние не попадали в одно окно дедупа. */
export function resetHapticsForTest() {
  last = null
}

function fire(kind: Kind, style: string, fn: () => void) {
  if (!sdk) return
  const t = performance.now()
  if (last && last.kind === kind && last.style === style && t - last.t < HAPTIC_DEDUP_MS) return
  last = { kind, style, t }
  try {
    fn()
  } catch {
    /* вне Telegram хаптики нет — молча пропускаем */
  }
}

type Impact = 'light' | 'medium' | 'soft' | 'rigid'
const impact = (style: Impact) => fire('impact', style, () => sdk?.hapticFeedback.impactOccurred.ifAvailable(style))
const notify = (type: 'success' | 'error' | 'warning') =>
  fire('notify', type, () => sdk?.hapticFeedback.notificationOccurred.ifAvailable(type))

export const haptic = {
  tap: () => impact('light'),
  tick: () => fire('select', '', () => sdk?.hapticFeedback.selectionChanged.ifAvailable()),
  success: () => notify('success'),
  snooze: () => impact('medium'),
  settle: () => impact('soft'),
  error: () => notify('error'),
  /** Открылось подтверждение разрушительного действия (`ConfirmSheet`). */
  warn: () => notify('warning'),
  undo: () => impact('rigid'),
  release: () => impact('soft'),
}
