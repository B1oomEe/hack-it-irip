import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api/client'
import HackEditSheet from '../components/HackEditSheet'
import { InlineError, ListSkeleton } from '../components/feedback'
import { List, Row } from '../components/list'
import { RegStatusChip, Segmented } from '../components/ui'
import { unwrap } from '../lib/api'
import { useNow } from '../lib/deadline'
import { formatRange } from '../lib/format'

type Scope = 'pool' | 'archived'
const SCOPES: readonly { value: Scope; label: string }[] = [
  { value: 'pool', label: 'Пул' },
  { value: 'archived', label: 'Архив' },
]

const TITLE = 'Каталог'
const EMPTY: Record<Scope, string> = { pool: 'В пуле пусто', archived: 'В архиве пусто' }

/** «Каталог» админки (бывшее «Правка хаков»): хаки пула и архива строками — название, даты,
 *  короткий чип регистрации; тап — шторка правки. Очередь ревью — колода `ReviewDeck`.
 *  Архив — не тупик: будущий дедлайн в правке возвращает хак в пул. */
export default function ReviewQueue() {
  const [scope, setScope] = useState<Scope>('pool')
  const [openId, setOpenId] = useState<number | null>(null)
  const now = useNow()
  const list = useQuery({
    queryKey: ['hackathons', scope],
    queryFn: async () =>
      unwrap(await api.GET('/api/hackathons', { params: { query: { status: scope } } }), 'Не удалось загрузить список'),
  })

  let empty = null
  if (list.isPending) empty = <ListSkeleton rows={4} />
  else if (list.error) empty = <InlineError error={list.error} />
  else if (list.data.length === 0) empty = <p className="m-0 px-1 text-subhead text-muted">{EMPTY[scope]}</p>

  return (
    <>
      <List
        title={TITLE}
        // сегмент — между заголовком и группой, на месте поля поиска
        search={<Segmented<Scope> label="Какие хаки" value={scope} options={SCOPES} onChange={setScope} block />}
        empty={empty}
      >
        {list.data?.map((x) => {
          const dates = formatRange(x.starts_on, x.ends_on)
          return (
            <Row
              key={x.id}
              title={x.title}
              subtitle={dates && <span data-num className="tabular-nums">{dates}</span>}
              // в «Архиве» чип «в архиве» у каждой строки — шум: сегмент уже это говорит
              trailing={scope === 'pool' ? <RegStatusChip hack={x} now={now} short /> : undefined}
              chevron
              onClick={() => setOpenId(x.id)}
            />
          )
        })}
      </List>
      {openId !== null && <HackEditSheet id={openId} onClose={() => setOpenId(null)} />}
    </>
  )
}
