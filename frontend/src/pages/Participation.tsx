import { isDemo } from '../demo/session'
import { useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type { components } from '../api/schema'
import EventRow from '../components/EventItem'
import EventSheet from '../components/EventSheet'
import Notes from '../components/Notes'
import StageTimeline from '../components/StageTimeline'
import StatusSheet from '../components/StatusSheet'
import SubmissionSheet from '../components/SubmissionSheet'
import { DetailSkeleton, ErrorState } from '../components/feedback'
import { IconGear, IconInfo } from '../components/icons'
import { Avatar, List, Row } from '../components/list'
import { BackLink, Button, Chip, DetailTitle, Overline, Section } from '../components/ui'
import { useMe, useRefetchOnReturn } from '../lib/api'
import { teamColor } from '../lib/calendar'
import { useNow } from '../lib/deadline'
import { STATUS_LABEL, STATUS_TONE, formatMsk, formatRange, memberSubtitle, mskTodayIso } from '../lib/format'
import { nextStatuses, useEventDelete, usePart, withoutHidden } from '../lib/part'
import { useBackButton } from '../lib/telegram'

type PartStatus = components['schemas']['PartStatus']
type TeamEvent = components['schemas']['TeamEventView']

const ABOUT = 'О хакатоне'
const MANAGE = 'Управление участием'
const CHANGE_STATUS = 'Изменить статус'
/** Пояснение статуса, пока команда не участвует (спека §5). */
const EXPLAINER: Partial<Record<PartStatus, string>> = {
  considering: 'Команда присматривается к хаку. Капитан решит, предлагать ли его всем.',
  proposed: 'Хак предложен команде — решаем, участвуем ли.',
  declined: 'Команда не участвует в этом хаке.',
}
const POLL_TITLE = { interest: 'Опрос: участвуем?', case: 'Опрос: кейс' } as const
/** Вступил в команду после конца регистрации (спека §3.1): дело «попроси капитана» — в Делах. */
const LATE_JOINER = 'Ты присоединился после регистрации — попроси капитана добавить тебя на платформе'

export default function Participation() {
  const id = Number(useParams().id)
  const me = useMe()
  const { data: p, isPending, error, refetch } = usePart(id)
  useRefetchOnReturn(['participation', id], ['me'])
  const location = useLocation()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [opened, setOpened] = useState<number | null>(null)
  const caseId = isDemo ? Number(params.get('case')) : opened
  function setCaseId(value: number | null) {
    if (!isDemo) return setOpened(value)
    const next = new URLSearchParams(params)
    if (value !== null) {
      next.set('case', String(value))
      setParams(next, { state: { caseFromParticipation: true } })
    } else if (location.state?.caseFromParticipation) {
      // Шторку открыли отсюда. Возвращаемся к участию без его дубля в истории.
      void navigate(-1)
    } else {
      // Прямая ссылка или «К кейсу»: предыдущей записи участия может не быть.
      next.delete('case')
      setParams(next, { replace: true })
    }
  }
  const meId = me.data?.user.id ?? -1
  const stageTitle = p?.stages.find((s) => s.id === p.outcome_stage_id)?.title
  // и пока грузится, и на 404/403 «Назад» есть: по истории, а с прямого захода — к командам
  useBackButton(p ? `/teams/${p.team.id}` : '/teams')
  const now = useNow()
  // «Изменить дату» у капитана — шторка ивента прямо поверх участия
  const [editing, setEditing] = useState<TeamEvent | null>(null)
  const events = useEventDelete(id)
  // «Изменить статус» у «не участвуем» — шторка статуса поверх участия, без ухода в управление
  const [statusOpen, setStatusOpen] = useState(false)

  if (isPending)
    return (
      <section>
        <DetailSkeleton />
      </section>
    )
  // сбой фонового перезапроса при уже показанном участии — экран остаётся
  if (!p)
    return (
      <section>
        <ErrorState title="Не удалось загрузить участие" error={error} onRetry={() => void refetch()} backTo="/teams" />
      </section>
    )

  const team = me.data?.teams.find((t) => t.id === p.team.id)
  const explainer = EXPLAINER[p.status]
  const cases = p.cases.filter((c) => c.selected)
  const selected = cases.find((c) => c.id === caseId)
  const outcome = p.outcome_place
    ? `${p.outcome_place} место`
    : stageTitle
      ? `Дошли до этапа «${stageTitle}»`
      : 'Завершено'

  return (
    <section>
      <BackLink to={`/teams/${p.team.id}`}>{p.team.name}</BackLink>
      <Overline dot={team ? teamColor(team.color ?? 0).fill : undefined}>{p.team.name}</Overline>
      <DetailTitle>{p.hackathon.title}</DetailTitle>
      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Chip tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Chip>
        <span data-num className="text-subhead text-muted tabular-nums">
          {formatRange(p.hackathon.starts_on, p.hackathon.ends_on)}
        </span>
      </div>

      <List aria-label="Участие">
        <Row
          to={`/hackathons/${p.hackathon.id}`}
          state={{ background: location }}
          leading={<IconInfo />}
          title={ABOUT}
        />
        {p.can_manage && <Row to={`/p/${id}/manage`} leading={<IconGear />} title={MANAGE} />}
      </List>

      {explainer && (
        <div className="mt-4 rounded-(--radius-card) bg-fill px-4 py-3">
          <p className="m-0 text-subhead text-ink-2">{explainer}</p>
          {/* вернуть из «не участвуем» — капитану, переходы прислал сервер */}
          {p.status === 'declined' && nextStatuses(p).length > 0 && (
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => setStatusOpen(true)}>
              {CHANGE_STATUS}
            </Button>
          )}
        </div>
      )}
      {statusOpen && <StatusSheet part={p} onClose={() => setStatusOpen(false)} />}
      {p.late_joiner && (
        <div className="mt-4 rounded-(--radius-card) bg-fill px-4 py-3">
          <p className="m-0 text-subhead text-ink-2">{LATE_JOINER}</p>
        </div>
      )}

      {p.status === 'finished' && (
        <List aria-label="Итог">
          <li className="px-4 py-4">
            <p className="m-0 text-title-2">{outcome}</p>
            {p.finished_at && (
              <p data-num className="mt-1 mb-0 text-subhead text-muted tabular-nums">
                {formatMsk(p.finished_at)}
              </p>
            )}
          </li>
        </List>
      )}

      <List title="Состав">
        {p.roster.map((r) => (
          <Row
            key={r.user.id}
            leading={<Avatar name={r.user.display_name} />}
            title={r.user.display_name}
            subtitle={memberSubtitle({ ...r.user, has_started_bot: r.has_started_bot })}
            trailing={r.user.id === p.team.captain_id ? 'капитан' : undefined}
          />
        ))}
      </List>

      <List title="Кейс">
        {cases.map((c) => (
          <Row
            key={c.id} title={c.title} wrap chevron
            subtitle={[c.track, 'Материалы к сдаче'].filter(Boolean).join(' · ')}
            onClick={() => setCaseId(c.id)}
          />
        ))}
        {!cases.length && (p.cases.length === 0
          ? <Row title="У хакатона пока нет кейсов" />
          : p.team.captain_id === meId && p.can_manage
            ? <Row title="Выбрать кейс" to={`/p/${id}/manage`} state={{ pickCases: true }} />
            : <Row title="Когда капитан выберет кейс, здесь появятся материалы к сдаче" />)}
      </List>
      {selected && me.data && (
        <SubmissionSheet
          key={`${id}:${selected.id}:${meId}`}
          partId={id} caseId={selected.id} caseTitle={selected.title} userId={meId}
          onClose={() => setCaseId(null)}
        />
      )}

      {p.polls.map((poll) => (
        <List key={poll.id} title={POLL_TITLE[poll.kind]}>
          {poll.options.map((o) => (
            <Row
              key={o.index}
              title={o.label}
              subtitle={o.voters.length > 0 ? o.voters.map((v) => v.display_name).join(', ') : undefined}
              trailing={<span className="tabular-nums">{o.voters.length}</span>}
            />
          ))}
        </List>
      ))}

      {p.stages.length > 0 && (
        <Section title="Этапы">
          <StageTimeline
            stages={withoutHidden(p.stages, events.hidden)}
            today={mskTodayIso(now)}
            renderEvent={(ev: TeamEvent) => (
              <EventRow ev={ev} partId={id} meId={meId} canManage={p.can_manage} onEdit={setEditing} />
            )}
          />
        </Section>
      )}
      {editing && p.can_manage && (
        <EventSheet part={p} event={editing} onDelete={events.remove} onClose={() => setEditing(null)} />
      )}

      <Notes partId={id} notes={p.notes} meId={meId} canManage={p.can_manage} hasChat={p.team.has_chat} />
    </section>
  )
}
