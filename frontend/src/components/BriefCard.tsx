import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { unwrap } from '../lib/api'
import { isHot, isOverdue, timeLeft } from '../lib/deadline'
import { FORMAT_LABEL, formatMskLocal, formatRange, mskLocalMoment, plural } from '../lib/format'
import { IconCheck, IconChevron, IconExternal } from './icons'
import Timeline from './Timeline'
import { Button, Card, Chip, PressA, PressLink } from './ui'

export type ReviewCard = components['schemas']['ReviewCard']
type Verdict = components['schemas']['BriefVerdict']

/** Флажок, который уже сказан строкой регистрации (красный чип «закрыта»), — без повтора в списке. */
const SAID_BY_REGISTRATION = 'Регистрация уже закрыта'

const VERDICT: Record<Verdict, { label: string; cls: string }> = {
  // инверсия ink/surface: читается сильнее нейтрального чипа, но не спорит с красным действием
  take: { label: 'Брать', cls: 'bg-ink text-surface' },
  maybe: { label: 'Подумать', cls: 'bg-rule text-ink-2' },
  skip: { label: 'Мимо', cls: 'border border-rule text-muted' },
}

/** Короткая причина провала сборки вместо сырого текста ошибки. */
function failureReason(error: string): string {
  return /таймаут/i.test(error) ? 'ИИ не ответил вовремя' : 'ИИ вернул неразборчивый ответ'
}

/** Досье собрано по старой версии хака и пересобирается: старый текст — приглушённо. */
const isRebuilding = (card: ReviewCard) => card.brief_status === 'pending' && !!card.brief

/** Блок ИИ: приглушается (только opacity), пока досье пересобирается. */
const dim = (on: boolean) => `transition-opacity duration-(--dur-short) ${on ? 'opacity-50' : ''}`

function domain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function Registration({ facts, now }: { facts: ReviewCard['facts']; now: Date }) {
  const at = facts.registration_closes_at
  if (!at) {
    return (
      <div>
        <div className="text-xl leading-tight font-extrabold tracking-tight">Регистрация</div>
        <div className="mt-0.5 text-sm text-muted">дата не найдена</div>
      </div>
    )
  }
  const due = mskLocalMoment(at).toISOString()
  const closed = isOverdue(due, now)
  const hasTime = at.length > 10
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        {/* «10 ноя» не разрывается переносом */}
        <div className="text-xl leading-tight font-extrabold tracking-tight">
          Регистрация до {formatMskLocal(at.slice(0, 10)).replace(' ', '\u00a0')}
        </div>
        <div className="mt-0.5 text-sm text-muted">
          {[hasTime ? `в ${at.slice(11, 16)} по Москве` : '', facts.registration_source === 'ai' ? 'дата из текста анонса' : '']
            .filter(Boolean)
            .join(', ')}
        </div>
      </div>
      <div className="shrink-0 text-right">
        {closed ? (
          <Chip tone="muted">закрыта</Chip>
        ) : (
          <span data-num className={`block text-[22px] leading-none font-extrabold tracking-tight ${isHot(due, now) ? 'text-accent' : ''}`}>
            {timeLeft(due, now)}
          </span>
        )}
      </div>
    </div>
  )
}

/** Верх досье: вердикт ИИ, или что досье (пере)собирается, или что сборка не удалась. */
function Verdict({ card }: { card: ReviewCard }) {
  const qc = useQueryClient()
  const rebuild = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST('/api/hackathons/{hack_id}/brief', { params: { path: { hack_id: card.hack.id } } }),
        'Не удалось запустить сборку',
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['review'] }),
  })

  if (card.brief_status === 'pending') {
    if (!card.brief) {
      return (
        <p role="status" className="m-0 mt-4 text-sm font-medium text-muted">
          ИИ собирает досье…
        </p>
      )
    }
    return (
      <div className="mt-4">
        <p role="status" className="m-0 text-sm font-medium text-muted">
          ИИ пересобирает досье…
        </p>
        <VerdictLine brief={card.brief} className={`mt-1.5 ${dim(true)}`} />
      </div>
    )
  }
  if (card.brief_status === 'failed') {
    return (
      <div className="mt-4 rounded-(--radius-inner) border border-rule p-3">
        <p className="m-0 text-base font-bold">ИИ не справился</p>
        {card.brief_error && <p className="m-0 mt-0.5 text-sm text-muted">{failureReason(card.brief_error)}</p>}
        <Button variant="secondary" className="mt-2" disabled={rebuild.isPending} onClick={() => rebuild.mutate()}>
          Собрать заново
        </Button>
        {rebuild.error && <p role="alert">{rebuild.error.message}</p>}
      </div>
    )
  }
  if (!card.brief) return null
  return <VerdictLine brief={card.brief} className="mt-4" />
}

function VerdictLine({ brief, className }: { brief: NonNullable<ReviewCard['brief']>; className: string }) {
  const v = VERDICT[brief.verdict]
  return (
    <div className={`flex flex-wrap items-baseline gap-x-2.5 gap-y-1 ${className}`}>
      <span className={`inline-flex items-center rounded-(--radius-pill) px-3 py-0.5 text-base font-bold ${v.cls}`}>{v.label}</span>
      <span className="min-w-0 text-base text-ink-2">{brief.verdict_reason}</span>
    </div>
  )
}

/** Текст досье от ИИ; пока собирается — скелетон на его месте. */
function BriefBody({ card }: { card: ReviewCard }) {
  if (card.brief_status === 'failed') return null
  const b = card.brief
  if (!b) {
    return (
      <div aria-hidden="true" className="mt-4 grid gap-2">
        {['w-full', 'w-11/12', 'w-2/3'].map((w) => (
          <div key={w} className={`h-3.5 rounded-full bg-rule motion-safe:animate-pulse ${w}`} />
        ))}
      </div>
    )
  }
  return (
    <div className={dim(isRebuilding(card))}>
      <p className="m-0 mt-4 text-base text-ink">{b.summary}</p>
      {b.audience && (
        <div className="mt-3">
          <div className="text-sm text-muted">Кому зайдёт</div>
          <div className="text-base text-ink-2">{b.audience}</div>
        </div>
      )}
      {(b.highlights ?? []).length > 0 && (
        <ul className="m-0 mt-3 grid list-none gap-1.5 p-0">
          {b.highlights!.map((x, i) => (
            <li key={`${i}-${x}`} className="flex items-start gap-2 text-base text-ink-2">
              <IconCheck width={18} height={18} className="mt-0.5 shrink-0 text-ink" />
              {x}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Досье хака на ревью: факты кодом видны сразу, блоки ИИ — когда досье собрано. */
export default function BriefCard({ card, now }: { card: ReviewCard; now: Date }) {
  const location = useLocation()
  const h = card.hack
  const f = card.facts
  const host = domain(card.source_url)
  const flags = card.flags.filter((x) => x !== SAID_BY_REGISTRATION)
  const dates = formatRange(f.starts_on, f.ends_on)
  const facts = [
    dates && (f.duration_days ? `${dates}, ${f.duration_days} ${plural(f.duration_days, ['день', 'дня', 'дней'])}` : dates),
    h.format && FORMAT_LABEL[h.format],
    h.location,
    h.prize && `приз ${h.prize}`,
    h.team_size && `команда ${h.team_size}`,
    card.stage_count > 0 && `${card.stage_count} ${plural(card.stage_count, ['этап', 'этапа', 'этапов'])}`,
    card.case_count > 0 && `${card.case_count} ${plural(card.case_count, ['кейс', 'кейса', 'кейсов'])}`,
  ].filter((x): x is string => !!x)

  return (
    <Card as="article" className="motion-safe:animate-rise-in">
      {h.organizer && <div className="text-sm text-muted">{h.organizer}</div>}
      <h3 className="m-0 text-[26px] leading-[1.1] font-extrabold tracking-tight break-words">{h.title}</h3>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {host && (
          <PressA
            href={card.source_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-(--radius-inner) font-medium text-ink"
          >
            {host}
            <IconExternal className="size-3.5 shrink-0 text-muted" />
          </PressA>
        )}
        {card.submitted_by && <span className="text-muted">Автор: {card.submitted_by.display_name}</span>}
      </div>

      <Verdict card={card} />

      <div className="mt-4 border-t border-rule pt-4">
        <Registration facts={f} now={now} />
      </div>

      {f.timeline.length > 0 && (
        <div className="mt-4">
          <Timeline points={f.timeline} now={now} />
        </div>
      )}

      <BriefBody card={card} />

      {flags.length > 0 && (
        <ul className="m-0 mt-4 flex list-none flex-wrap gap-1.5 p-0" aria-label="Флажки">
          {flags.map((x) => (
            <li key={x}>
              {/* красный — только у действий и срочного; флажки — справочные */}
              <Chip>{x}</Chip>
            </li>
          ))}
        </ul>
      )}

      {card.duplicates.length > 0 && (
        <div className="mt-4 rounded-(--radius-inner) border border-rule p-3">
          <div className="text-sm text-muted">Похоже на уже добавленное:</div>
          <ul className="m-0 mt-1 grid list-none gap-1 p-0">
            {card.duplicates.map((d) => (
              <li key={d.id}>
                <PressLink
                  to={`/hackathons/${d.id}`}
                  state={{ background: location }}
                  className="inline-flex min-h-11 items-center gap-1 rounded-(--radius-inner) text-base font-medium text-ink"
                >
                  {d.title}
                  <IconChevron className="size-4 shrink-0 text-muted" />
                </PressLink>
              </li>
            ))}
          </ul>
        </div>
      )}

      {facts.length > 0 && (
        <ul className="m-0 mt-4 flex list-none flex-wrap gap-1.5 p-0" aria-label="Факты">
          {facts.map((x) => (
            <li key={x} data-num>
              <Chip>{x}</Chip>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
