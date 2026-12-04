import type { components } from '../api/schema'
import { openTgLink } from '../lib/telegram'
import Sheet, { SheetFooter } from './Sheet'
import { Button, SheetTitle } from './ui'

type TeamDetail = components['schemas']['TeamDetail']

/** Что шторке нужно от команды: привязан ли чат и ссылка привязки — её сервер отдаёт только
 *  капитану и суперадмину (`bind_url`), у участника её нет. */
type ChatTeam = Pick<TeamDetail, 'has_chat'> & { bind_url?: string | null }

/** Тексты — спека §5 («чат»). */
const TITLE = 'Чат команды'
const UNBOUND_CAPTAIN = 'Привяжите групповой чат команды — туда будут приходить анонсы участия, итоги и важные заметки.'
const STEPS = ['Нажмите кнопку и выберите чат команды.', 'Бот добавится и привяжет чат сам.']
const ADD_BOT = 'Добавить бота в чат'
const FALLBACK = 'Бот уже в чате? Отправьте там команду /bindchat.'
const UNBOUND_MEMBER = 'Чат ещё не привязан. Привязать его может капитан.'
const BOUND = 'Чат привязан. Анонсы участия, итоги и важные заметки приходят туда.'
const REBIND = 'Привязать другой чат'

/**
 * Чат команды (спека §3): как привязать групповой чат. Капитан без чата — два шага и
 * «Добавить бота в чат»: ссылка `startgroup` открывает выбор группы в Telegram, бот привязывает
 * чат сам; запасной путь — `/bindchat`. Участник — только текст. Привязан — текст и у капитана
 * «Привязать другой чат» (та же ссылка). Что чат привязался, экран узнаёт перезапросом команды
 * при возврате в мини-апп (`useRefetchOnReturn` у экрана) — шторка показывает новое сама.
 */
export default function ChatSheet({ team, onClose }: { team: ChatTeam; onClose: () => void }) {
  const bindUrl = team.bind_url ?? null
  return (
    <Sheet label={TITLE} size="auto" onClose={onClose}>
      <div className="grid gap-2.5 pt-1.5 pb-2">
        <SheetTitle>{TITLE}</SheetTitle>
        <p className="m-0 text-body text-ink-2">{team.has_chat ? BOUND : bindUrl ? UNBOUND_CAPTAIN : UNBOUND_MEMBER}</p>
      </div>
      {!team.has_chat && bindUrl && (
        <ol className="mt-2 mb-0 grid list-none gap-3 p-0">
          {STEPS.map((step, i) => (
            <li key={step} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-fill text-subhead font-semibold text-ink tabular-nums"
              >
                {i + 1}
              </span>
              <span className="pt-0.5 text-body text-ink">{step}</span>
            </li>
          ))}
        </ol>
      )}
      {bindUrl && (
        <SheetFooter>
          {team.has_chat ? (
            <Button variant="secondary" size="lg" block onClick={() => openTgLink(bindUrl)}>
              {REBIND}
            </Button>
          ) : (
            <>
              <Button variant="primary" size="lg" block onClick={() => openTgLink(bindUrl)}>
                {ADD_BOT}
              </Button>
              <p className="m-0 text-center text-footnote text-muted">{FALLBACK}</p>
            </>
          )}
        </SheetFooter>
      )}
    </Sheet>
  )
}
