import { isDemo } from '../demo/session'
import { useMutation } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { humanError, unwrap } from '../lib/api'
import { STATUS_LABEL } from '../lib/format'
import { haptic } from '../lib/haptics'
import { nextStatuses, useApplyPart } from '../lib/part'
import { useToast } from './feedback'
import { IconCheck } from './icons'
import { List, Row } from './list'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { ConfirmSheet } from './sheets'
import { Button, SheetTitle } from './ui'

type Part = components['schemas']['ParticipationView']
type Status = components['schemas']['PartStatus']

const CANCEL = 'Отмена'

/** Шторка статуса (спека §5): заголовок, варианты с описаниями — в этом порядке. */
const STATUS_TITLE = 'Статус участия'
const STATUS_OPTIONS: { value: Exclude<Status, 'finished'>; label: string; text: string }[] = [
  { value: 'considering', label: 'Рассматриваем', text: 'Команда присматривается к хаку.' },
  {
    value: 'proposed',
    label: 'Предложен',
    text: isDemo ? 'Команда решает, участвовать ли в хакатоне.' : 'Хак обсуждают в команде. Спросить всех можно постом с опросом — ниже, в «Пост в чат команды».',
  },
  { value: 'participating', label: 'Участвуем', text: isDemo ? 'У участников появятся дела.' : 'У состава появятся дела и напоминания. Если чат привязан — объявим в чате.' },
  { value: 'declined', label: 'Не участвуем', text: isDemo ? 'Дела по хаку остановятся. Вернуть участие можно в любой момент.' : 'Дела и напоминания по хаку остановятся. Вернуть можно в любой момент.' },
]
const DECLINE = {
  title: 'Снять участие?',
  text: isDemo ? 'Дела остановятся для всего состава. Вернуть участие можно в любой момент.' : 'Дела и напоминания по этому хаку перестанут приходить всему составу. Вернуть участие можно в любой момент.',
  confirmLabel: 'Снять участие',
}
const statusDone = (s: Status) => `Статус: ${STATUS_LABEL[s]}`

/** Снять участие — разрушительно (у состава пропадут дела): только через подтверждение. */
const needsConfirm = (from: Status, to: Status) => from === 'participating' && to === 'declined'

function StatusBody({ part, onPick }: { part: Part; onPick: (s: Status) => void }) {
  const { close } = useSheet()
  const allowed = nextStatuses(part)
  const shown = STATUS_OPTIONS.filter((o) => o.value === part.status || allowed.includes(o.value))
  return (
    <>
      <div className="pt-1.5 pb-1">
        <SheetTitle>{STATUS_TITLE}</SheetTitle>
      </div>
      <div className="[&>section]:mt-4">
        <List aria-label={STATUS_TITLE}>
          {shown.map((o) => {
            const current = o.value === part.status
            return (
              <Row
                key={o.value}
                role="radio"
                checked={current}
                title={o.label}
                subtitle={o.text}
                wrap
                trailing={current ? <IconCheck data-selected aria-hidden="true" width={20} height={20} className="text-ink" /> : undefined}
                // выбор отвечает своим «tick»
                haptic={false}
                onClick={() => {
                  if (!current) {
                    haptic.tick()
                    onPick(o.value)
                  }
                  close()
                }}
              />
            )
          })}
        </List>
      </div>
      <SheetFooter>
        <Button variant="tertiary" size="lg" block onClick={close}>
          {CANCEL}
        </Button>
      </SheetFooter>
    </>
  )
}

/**
 * Статус участия (спека §2 «Управление участием», «Участие»): шторка `auto`, текущий и
 * разрешённые сервером переходы (`next_statuses`) строками с описаниями. Тап по разрешённому — сразу применить, тост «Статус: …»;
 * «участвуем → не участвуем» — сначала `ConfirmSheet` «Снять участие?» (открывается, когда
 * шторка выбора уехала). `onClose` — всё закрылось, родитель размонтирует.
 */
export default function StatusSheet({ part, onClose }: { part: Part; onClose: () => void }) {
  const apply = useApplyPart(part.id)
  const toast = useToast()
  const [confirming, setConfirming] = useState(false)
  const picked = useRef<Status | null>(null)
  const from = part.status
  const setStatus = useMutation({
    mutationFn: async (status: Status) =>
      unwrap(
        await api.POST('/api/participations/{part_id}/status', { params: { path: { part_id: part.id } }, body: { status } }),
        'Не удалось сменить статус',
      ),
    onSuccess: (v, status) => {
      apply(v)
      haptic.success()
      toast.show({ kind: 'info', text: statusDone(status) })
    },
    // ошибка снятия участия — в подтверждении; остальные переходы шторку уже закрыли — тостом
    onError: (e, status) => {
      if (!needsConfirm(from, status)) toast.show({ kind: 'error', text: humanError(e) })
    },
  })

  if (confirming)
    return (
      <ConfirmSheet
        open
        {...DECLINE}
        pending={setStatus.isPending}
        error={setStatus.error}
        onConfirm={() => setStatus.mutate('declined', { onSuccess: onClose })}
        onCancel={onClose}
      />
    )
  return (
    <Sheet
      label={STATUS_TITLE}
      size="auto"
      onClose={() => {
        const s = picked.current
        picked.current = null
        if (s !== null && needsConfirm(from, s)) setConfirming(true)
        else onClose()
      }}
    >
      <StatusBody
        part={part}
        onPick={(s) => {
          picked.current = s
          if (!needsConfirm(from, s)) setStatus.mutate(s)
        }}
      />
    </Sheet>
  )
}
