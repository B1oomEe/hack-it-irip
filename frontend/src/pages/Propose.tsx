import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { Location } from 'react-router-dom'
import ProposeHack from '../components/ProposeHack'
import Sheet from '../components/Sheet'
import { SheetHeader } from '../components/sheets'
import { BackLink, DetailTitle } from '../components/ui'
import { useBackButton } from '../lib/telegram'

const TITLE = 'Новый хак'

/** Экран под шторкой «Новый хак», если она открыта не из Пула (прямой заход по `/propose`). */
// рядом с маршрутом: App подставляет тот же фон (fast refresh тут не важен)
// oxlint-disable-next-line react/only-export-components
export const PROPOSE_BACKGROUND = { pathname: '/', search: '', hash: '', state: null, key: 'propose-bg' } satisfies Location

/** «Новый хак» поверх Пула (шторка `full`): закрыть — шаг назад по истории; при прямом заходе
 *  истории нет — тогда на Пул. Ссылки на хаки изнутри открывают шторку хака над тем же Пулом. */
export function ProposeSheet() {
  const navigate = useNavigate()
  const location = useLocation()
  const background = (location.state as { background?: Location } | null)?.background ?? PROPOSE_BACKGROUND
  // первая запись истории (заход по ссылке) — ключ 'default': назад некуда
  const first = location.key === 'default'
  const close = useCallback(() => (first ? navigate('/', { replace: true }) : navigate(-1)), [first, navigate])
  return (
    <Sheet label={TITLE} size="full" onClose={close}>
      <SheetHeader title={TITLE} />
      <ProposeHack linkState={{ background }} />
    </Sheet>
  )
}

/** «Новый хак» экраном — без фич motion шторка не въедет (Решение плана 10). */
export default function Propose() {
  const navigate = useNavigate()
  useBackButton('/')
  return (
    <section>
      <BackLink to="/">Пул</BackLink>
      <div className="mt-1 mb-4">
        <DetailTitle>{TITLE}</DetailTitle>
      </div>
      <ProposeHack onClose={() => navigate('/')} />
    </section>
  )
}
