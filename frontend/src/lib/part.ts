import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, fetchKeepalive } from '../api/client'
import type { components } from '../api/schema'
import { humanError, unwrap } from './api'
import { useDeferredAction } from './defer'
import { useToast } from './toast'

type PartStatus = components['schemas']['PartStatus']
type Part = components['schemas']['ParticipationView']
type Ev = components['schemas']['TeamEventView']

const EVENT_DELETED = 'Ивент удалён'

export function usePart(id: number) {
  return useQuery({
    queryKey: ['participation', id],
    queryFn: async () =>
      unwrap(await api.GET('/api/participations/{part_id}', { params: { path: { part_id: id } } }), 'Не удалось загрузить участие'),
  })
}

/**
 * Разрешённые переходы статуса — ровно то, что прислал сервер (`next_statuses`: из `_TRANSITIONS`,
 * без «завершён» — он только через завершение; не капитану — пусто). Своей таблицы у фронта нет.
 */
export const nextStatuses = (p: Pick<Part, 'next_statuses'>): PartStatus[] => p.next_statuses ?? []

/** Ответ сервера с участием — в кеш; дела, команда и хак зависят от статуса, состава и ивентов. */
export function useApplyPart(id: number) {
  const qc = useQueryClient()
  return (v: Part) => {
    qc.setQueryData(['participation', id], v)
    qc.invalidateQueries({ queryKey: ['my-actions'] })
    qc.invalidateQueries({ queryKey: ['team'] })
  }
}

/**
 * Удалить свой ивент с «Вернуть» (спека §1.13): строка пропадает сразу, `DELETE` уходит, когда
 * тост закрылся сам, пришло следующее действие или экран ушёл. `hidden` — ивенты, чей запрос
 * ещё ждёт; экран их не показывает (`withoutHidden`).
 */
export function useEventDelete(partId: number): { hidden: ReadonlySet<number>; remove: (ev: Ev) => void } {
  const qc = useQueryClient()
  const toast = useToast()
  const defer = useDeferredAction()
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set())
  const unhide = (id: number) =>
    setHidden((s) => {
      const next = new Set(s)
      next.delete(id)
      return next
    })
  const commit = async (id: number) => {
    try {
      unwrap(await api.DELETE('/api/team-events/{event_id}', { params: { path: { event_id: id } } }), 'Не удалось удалить ивент')
    } catch (e) {
      unhide(id)
      toast.show({ kind: 'error', text: humanError(e) })
    }
    qc.invalidateQueries({ queryKey: ['participation', partId] })
    qc.invalidateQueries({ queryKey: ['my-actions'] })
  }
  const remove = (ev: Ev) =>
    defer({
      key: `event-${ev.id}`,
      text: EVENT_DELETED,
      hide: () => setHidden((s) => new Set(s).add(ev.id)),
      restore: () => unhide(ev.id),
      commit: () => void commit(ev.id),
      commitKeepalive: () => {
        fetchKeepalive('DELETE', `/api/team-events/${ev.id}`).catch(() => {})
      },
    })
  return { hidden, remove }
}

/** Этапы без ивентов, чьё удаление ждёт «Вернуть». */
export function withoutHidden<S extends { events: { id: number }[] }>(stages: S[], hidden: ReadonlySet<number>): S[] {
  if (hidden.size === 0) return stages
  return stages.map((s) => ({ ...s, events: s.events.filter((e) => !hidden.has(e.id)) }))
}
