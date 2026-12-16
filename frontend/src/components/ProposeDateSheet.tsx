import { isDemo } from '../demo/session'
import { useMutation } from '@tanstack/react-query'
import { api } from '../api/client'
import { humanError, unwrap } from '../lib/api'
import { formatMsk, isoToMskLocal, mskLocalToIso } from '../lib/format'
import { haptic } from '../lib/haptics'
import { useToast } from './feedback'
import { DateTimeSheet } from './pickers'

const TITLE = 'Предложить другую дату'
const NOTE = isDemo ? 'Предложение сохранится в учебной команде. Доставка в бот отключена.' : 'Капитан получит предложение в боте. Если примет — срок поменяется у всей команды.'
const SEND = isDemo ? 'Сохранить предложение' : 'Отправить капитану'
const SENT = isDemo ? 'Предложение сохранено в демо' : 'Предложение отправлено капитану'
const now = (due: string) => `Сейчас: до ${formatMsk(due)}`

type ProposeEvent = { id: number; due_at?: string | null }

/**
 * «Предложить другую дату» события участия (спека §2, «Участие»): `DateTimeSheet` со временем,
 * старт — текущий срок. «Отправить капитану» закрывает шторку сразу, итог — тостом: успех
 * («Предложение отправлено капитану») или человеческая ошибка. Держите компонент
 * смонтированным и переключайте `open`: запрос доживает до ответа и после закрытия шторки.
 */
export default function ProposeDateSheet({
  open,
  event,
  onClose,
}: {
  open: boolean
  event: ProposeEvent
  onClose: () => void
}) {
  const toast = useToast()
  const propose = useMutation({
    mutationFn: async (local: string) =>
      unwrap(
        await api.POST('/api/proposals', {
          body: { team_event_id: event.id, comment: '', new_due_at: mskLocalToIso(local) },
        }),
        'Не удалось отправить предложение',
      ),
    onSuccess: () => {
      haptic.success()
      toast.show({ kind: 'info', text: SENT })
    },
    onError: (e) => toast.show({ kind: 'error', text: humanError(e) }),
  })
  return (
    <DateTimeSheet
      open={open}
      title={TITLE}
      // пояснение — сразу под «Сейчас: …», а не под выбором: в шторке `auto` на телефоне низ
      // сетки уходит под закреплённый футер, и подпись внизу видна только после прокрутки
      subtitle={
        <>
          {event.due_at && <span className="block">{now(event.due_at)}</span>}
          <span className={`block ${event.due_at ? 'mt-1' : ''}`}>{NOTE}</span>
        </>
      }
      value={isoToMskLocal(event.due_at) || null}
      withTime="required"
      doneLabel={SEND}
      onDone={(v) => {
        if (v) propose.mutate(v)
      }}
      onClose={onClose}
    />
  )
}
