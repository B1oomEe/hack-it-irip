import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useMemo, useState } from 'react'
import { api } from '../api/client'
import { unwrap } from '../lib/api'
import { hackToDraft } from '../lib/draft'
import { haptic } from '../lib/haptics'
import DraftForm, { type Draft } from './DraftForm'
import { DetailSkeleton, InlineError } from './feedback'
import Sheet, { SheetFooter } from './Sheet'
import { SheetHeader } from './sheets'
import { Button } from './ui'

/**
 * Правка хака суперадмином (колода ревью, «Каталог» админки): шторка `full` (спека §1.12),
 * «Отмена» в шапке, редактор досье, «Сохранить» — закреплённым низом. Начатая правка —
 * `dirty`: закрыть свайпом, «Назад» или «Отмена» спросит (спека §1.12). Сохранили — шторка
 * закрывается, списки и досье перезапрашиваются (досье пересоберётся само: сервер видит, что
 * хак правили).
 */
export default function HackEditSheet({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient()
  const formId = useId()
  const [invalid, setInvalid] = useState<string | null>(null)
  const detail = useQuery({
    queryKey: ['hackathon', id],
    queryFn: async () =>
      unwrap(await api.GET('/api/hackathons/{hack_id}', { params: { path: { hack_id: id } } }), 'Не удалось загрузить хакатон'),
  })
  const initial = useMemo(() => (detail.data ? hackToDraft(detail.data) : null), [detail.data])
  // текущая правка из формы (первый вызов — начальное значение): отличается — есть что терять
  const [current, setCurrent] = useState<Draft | null>(null)
  const dirty = !!initial && !!current && JSON.stringify(current) !== JSON.stringify(initial)
  const save = useMutation({
    mutationFn: async (draft: Draft) =>
      unwrap(await api.PUT('/api/hackathons/{hack_id}', { params: { path: { hack_id: id } }, body: { draft } }), 'Не удалось сохранить'),
    onSuccess: () => {
      haptic.success()
      qc.invalidateQueries({ queryKey: ['review'] })
      qc.invalidateQueries({ queryKey: ['hackathons'] })
      qc.invalidateQueries({ queryKey: ['hackathon'] })
      onClose()
    },
  })
  return (
    <Sheet label="Правка хакатона" size="full" dirty={dirty} locked={save.isPending} onClose={onClose}>
      <SheetHeader title="Правка" />
      {detail.isPending && <DetailSkeleton />}
      {detail.error && (
        <div className="mt-4">
          <InlineError error={detail.error} />
        </div>
      )}
      {initial && (
        <>
          <DraftForm
            formId={formId}
            footerless
            initial={initial}
            onChange={setCurrent}
            onInvalid={setInvalid}
            onSubmit={(d) => save.mutate(d)}
          />
          <SheetFooter error={invalid ? new Error(invalid) : save.error}>
            <Button type="submit" form={formId} variant="primary" size="lg" block pending={save.isPending}>
              Сохранить
            </Button>
          </SheetFooter>
        </>
      )}
    </Sheet>
  )
}
