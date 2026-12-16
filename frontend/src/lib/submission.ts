import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { ApiError, unwrap, useRefetchOnReturn } from './api'

export type Submission = components['schemas']['SubmissionView']
export type Scope = { partId: number; caseId: number; userId: number }
type Change =
  | { kind: 'add'; body: components['schemas']['SubmissionItemIn'] }
  | { kind: 'assign'; id: number; body: components['schemas']['SubmissionAssigneeIn'] }
  | { kind: 'link'; id: number; body: components['schemas']['SubmissionLinkIn'] }
  | { kind: 'confirm'; body: components['schemas']['SubmissionRevisionIn'] }

const root = '/api/participations/{part_id}/cases/{case_id}/submission'
const key = (scope: Scope) => ['submission', scope.partId, scope.caseId, scope.userId]
const path = (scope: Scope) => ({ part_id: scope.partId, case_id: scope.caseId })

// Запоздалый ответ не может откатить ссылку или снять отметку той же ревизии.
function latest(prev: Submission | undefined, next: Submission) {
  if (prev && (prev.revision > next.revision ||
    (prev.revision === next.revision && prev.confirmed_at && !next.confirmed_at))) return prev
  return next
}

export function useSubmission(scope: Scope) {
  const client = useQueryClient()
  const queryKey = key(scope)
  useRefetchOnReturn(queryKey)
  return useQuery({
    queryKey,
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      const view = unwrap(await api.GET(root, { params: { path: path(scope) }, signal }), 'Не удалось загрузить материалы')
      return latest(client.getQueryData<Submission>(queryKey), view)
    },
  })
}

async function write(scope: Scope, change: Change): Promise<Submission> {
  const base = path(scope)
  const params = { path: base }
  switch (change.kind) {
    case 'add':
      return unwrap(await api.POST(`${root}/items`, { params, body: change.body }), 'Не удалось добавить материал')
    case 'assign':
      return unwrap(await api.PUT(`${root}/items/{item_id}/assignee`, {
        params: { path: { ...base, item_id: change.id } }, body: change.body,
      }), 'Не удалось назначить ответственного')
    case 'link':
      return unwrap(await api.PUT(`${root}/items/{item_id}/link`, {
        params: { path: { ...base, item_id: change.id } }, body: change.body,
      }), 'Не удалось сохранить ссылку')
    case 'confirm':
      return unwrap(await api.POST(`${root}/confirm`, { params, body: change.body }), 'Не удалось подтвердить готовность')
  }
}

export function useChangeSubmission(scope: Scope) {
  const client = useQueryClient()
  const queryKey = key(scope)
  return useMutation({
    mutationFn: (change: Change) => write(scope, change),
    onMutate: () => client.getQueryData<Submission>(queryKey),
    onSuccess: async (view, _change, before) => {
      const current = client.getQueryState<Submission>(queryKey)
      if (!current) return
      // В пути мог обновиться состав или капитан без изменения revision. Если чтение
      // пересеклось с записью, заново получаем права вместо возврата старых кнопок.
      if (current.status !== 'success' || current.fetchStatus !== 'idle' || current.data !== before) {
        await client.invalidateQueries({ queryKey })
        return
      }
      client.setQueryData(queryKey, latest(current.data, view))
    },
    onError: async (error, change) => {
      if (!(error instanceof ApiError)) return
      const checkRoster = error.status === 422 && (change.kind === 'assign' || change.kind === 'add')
      if (checkRoster || [403, 404, 409].includes(error.status)) await client.invalidateQueries({ queryKey })
    },
  })
}
