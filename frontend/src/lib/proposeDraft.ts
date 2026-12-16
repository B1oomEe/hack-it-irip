import { demoStorage } from '../demo/session'
import type { Draft } from './draft'

/**
 * Черновик «Предложить хак» — только на этом устройстве (`localStorage`). Сохраняет вызывающий
 * с дебаунсом 500 мс; успешная отправка черновик удаляет. Хранилище может не работать (приватное
 * окно, запрет сайта) — тогда черновика просто нет, без ошибок.
 */
export type SavedDraft = { url: string; draft: Draft }

const KEY = demoStorage('hk:propose-draft')

/** Черновик ли это (а не мусор старой версии или чужая запись под тем же ключом). */
function isSaved(v: unknown): v is SavedDraft {
  if (!v || typeof v !== 'object') return false
  const { url, draft } = v as { url?: unknown; draft?: unknown }
  if (typeof url !== 'string' || !draft || typeof draft !== 'object') return false
  const { title, stages } = draft as { title?: unknown; stages?: unknown }
  return typeof title === 'string' && (stages === undefined || Array.isArray(stages))
}

export function saveDraft(v: SavedDraft): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v))
  } catch {
    /* хранилище недоступно — черновик не сохранится */
  }
}

export function loadDraft(): SavedDraft | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const v: unknown = JSON.parse(raw)
    return isSaved(v) ? v : null
  } catch {
    return null
  }
}

export function clearDraft(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* нечего чистить */
  }
}
