import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { DetailSkeleton, ErrorState, useToast } from '../components/feedback'
import { Fact, List, Row, TeamDot } from '../components/list'
import { SelectSheet } from '../components/pickers'
import type { Option } from '../components/pickers'
import { SheetFooter } from '../components/Sheet'
import StageTimeline from '../components/StageTimeline'
import {
  BackLink,
  Button,
  buttonClass,
  Chip,
  DetailTitle,
  PressLink,
  RegStatusChip,
  Section,
  SheetTitle,
} from '../components/ui'
import { ApiError, unwrap, useMe } from '../lib/api'
import { regChip, useNow } from '../lib/deadline'
import { FORMAT_LABEL, formatMsk, formatRange, membersText, mskTodayIso, STATUS_LABEL, STATUS_TONE } from '../lib/format'
import { haptic } from '../lib/haptics'
import { useBackButton } from '../lib/telegram'

const LOAD_ERROR = 'Не удалось загрузить хакатон'
const SHOW_MORE = 'Показать полностью'
/** Длиннее — заголовок может обрезаться (4 строки), полное название дублируется фактом. */
const LONG_TITLE = 80

// футер «Взять в команду» — спека §5
const TAKE = 'Взять в команду'
const TAKE_MANY = 'Взять в команду…'
const TAKE_TITLE = 'Какой команде?'
const TAKEN_REASON = 'уже взяли'
const OPEN = 'Открыть участие'
const OPEN_MANY = 'Открыть участие…'
const OPEN_TITLE = 'Участие какой команды?'
const ARCHIVED_NOTE = 'Регистрация закрыта — хак в архиве. Взять его уже нельзя.'
const CAPTAIN_ONLY = 'Взять хак в команду может капитан.'
const TAKE_ERROR = 'Не удалось взять хак в команду'
const CONFLICT_TOAST = 'Команда уже взяла этот хак'
const intoTeam = (name: string) => `В команду «${name}»`
const takenToast = (name: string) => `Хак у команды «${name}»`
const inWork = (name: string | undefined) => (name ? `В работе у «${name}»` : 'В работе у команды')

type TeamBrief = components['schemas']['TeamBrief']
type TeamPart = components['schemas']['TeamParticipation']

/** «Команда уже взяла этот хакатон» — гонка с другим устройством: не ошибка, а новое состояние. */
const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409

/** Домен ссылки без «www.» — подзаголовок строки; кривой адрес — без подзаголовка. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Описание: свёрнуто до 6 строк; «Показать полностью» — только если текст правда не влез. */
function Description({ text }: { text: string }) {
  const id = useId()
  const ref = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open) return
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1)
    measure()
    // шрифт догрузился, ширина изменилась — перемерить
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, text])
  return (
    <div className="mt-5 px-1">
      <p
        ref={ref}
        id={id}
        data-description
        className={`m-0 text-body break-words whitespace-pre-line ${open ? '' : 'line-clamp-6'}`}
      >
        {text}
      </p>
      {overflows && !open && (
        <Button
          variant="tertiary"
          size="sm"
          className="-ml-3 mt-1"
          aria-expanded={false}
          aria-controls={id}
          onClick={() => setOpen(true)}
        >
          {SHOW_MORE}
        </Button>
      )}
    </div>
  )
}

/** Прямой заход — экран целиком, с «Назад» к Пулу. */
function HackathonScreen() {
  useBackButton('/')
  return <HackathonBody />
}

/** В шторке «Назад» и кнопку Telegram ведёт сама шторка. */
export default function Hackathon({ inSheet }: { inSheet?: boolean }) {
  return inSheet ? <HackathonBody inSheet /> : <HackathonScreen />
}

function HackathonBody({ inSheet }: { inSheet?: boolean }) {
  const id = Number(useParams().id)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const me = useMe()
  const { data: h, isPending, error, refetch } = useQuery({
    queryKey: ['hackathon', id],
    queryFn: async () =>
      unwrap(await api.GET('/api/hackathons/{hack_id}', { params: { path: { hack_id: id } } }), LOAD_ERROR),
  })
  const now = useNow()
  const toast = useToast()
  const [picker, setPicker] = useState<'take' | 'open' | null>(null)
  const take = useMutation({
    mutationFn: async (team: TeamBrief) =>
      unwrap(
        await api.POST('/api/teams/{team_id}/participations', {
          params: { path: { team_id: team.id } },
          body: { hackathon_id: id },
        }),
        TAKE_ERROR,
      ),
    onSuccess: (p, team) => {
      haptic.success()
      toast.show({ kind: 'info', text: takenToast(team.name) })
      qc.invalidateQueries({ queryKey: ['hackathon', id] })
      navigate(`/p/${p.id}`)
    },
    onError: (e) => {
      // хак перечитываем при любой ошибке: его могли взять с другого устройства или убрать в архив
      qc.invalidateQueries({ queryKey: ['hackathon', id] })
      if (isConflict(e)) toast.show({ kind: 'info', text: CONFLICT_TOAST })
    },
  })

  if (isPending) {
    return (
      <section>
        {!inSheet && <BackLink to="/">Пул</BackLink>}
        <DetailSkeleton />
      </section>
    )
  }
  if (!h) {
    return (
      <section>
        {!inSheet && <BackLink to="/">Пул</BackLink>}
        <ErrorState title={LOAD_ERROR} error={error} onRetry={() => refetch()} backTo="/" />
      </section>
    )
  }

  // участия моих команд в этом хаке (любых, не только капитанских); имя и цвет — из /me
  const mine = h.my_participations ?? []
  const teams = me.data?.teams ?? []
  const partOf = (teamId: number) => mine.find((p) => p.team_id === teamId)
  const captainTeams = teams.filter((t) => t.is_captain)
  const freeTeams = captainTeams.filter((t) => !partOf(t.id))
  const takenTeams = captainTeams.flatMap((t) => {
    const p = partOf(t.id)
    return p ? [{ team: t, part: p }] : []
  })
  const footer = takeFooter(h.status, captainTeams.length, freeTeams.length, takenTeams.length)
  // не капитан: подпись в конце, пока есть своя команда без этого хака (или команд нет вовсе)
  const captainOnly =
    h.status === 'pool' && captainTeams.length === 0 && !(teams.length > 0 && teams.every((t) => partOf(t.id)))
  const openPart = (pid: number) => navigate(`/p/${pid}`)
  const takeOptions: Option<number>[] = captainTeams.map((t) => {
    const taken = !!partOf(t.id)
    return {
      value: t.id,
      label: t.name,
      // сервер всегда шлёт ≥ 1 (капитан); без поля (старый кеш `/me`) — без подзаголовка
      description: t.members_count ? membersText(t.members_count) : undefined,
      leading: <TeamDot color={t.color ?? 0} />,
      disabled: taken,
      reason: taken ? TAKEN_REASON : undefined,
    }
  })
  const openOptions: Option<number>[] = takenTeams.map(({ team, part }) => ({
    value: part.participation_id,
    label: team.name,
    description: STATUS_LABEL[part.status],
    leading: <TeamDot color={team.color ?? 0} />,
  }))
  // конфликт — тост и «Открыть участие» после перечитывания, не текст ошибки
  const takeError = isConflict(take.error) ? undefined : take.error

  const regSoon = h.registration_deadline ? regChip(h, now).tone === 'deadline' : false
  const links = [
    ...(h.website ? [{ label: 'Сайт', url: h.website }] : []),
    ...(h.registration_url ? [{ label: 'Регистрация', url: h.registration_url }] : []),
    ...h.links.map((l) => ({ label: l.label || l.url, url: l.url })),
  ]

  return (
    <section>
      {!inSheet && <BackLink to="/">Пул</BackLink>}
      {inSheet ? <SheetTitle>{h.title}</SheetTitle> : <DetailTitle>{h.title}</DetailTitle>}
      <div className="mt-2 flex flex-wrap gap-2">
        <RegStatusChip hack={h} now={now} />
      </div>

      {mine.length > 0 && (
        <List aria-label="В работе у команд">
          {mine.map((p) => (
            <InWorkRow key={p.participation_id} part={p} team={teams.find((t) => t.id === p.team_id)} />
          ))}
        </List>
      )}

      <List aria-label="О хакатоне">
        {h.title.length > LONG_TITLE && <Fact label="Название">{h.title}</Fact>}
        {h.organizer && <Fact label="Организатор">{h.organizer}</Fact>}
        {h.format && <Fact label="Формат">{FORMAT_LABEL[h.format]}</Fact>}
        {h.location && <Fact label="Место">{h.location}</Fact>}
        {(h.starts_on || h.ends_on) && (
          <Fact label="Даты" num>
            {formatRange(h.starts_on, h.ends_on)}
          </Fact>
        )}
        {h.registration_deadline && (
          <Fact label="Регистрация до" num tone={regSoon ? 'deadline' : undefined}>
            {formatMsk(h.registration_deadline)}
          </Fact>
        )}
        {h.prize && (
          <Fact label="Призовой фонд" num>
            {h.prize}
          </Fact>
        )}
        {h.team_size && <Fact label="Команда">{h.team_size}</Fact>}
      </List>

      {h.description && <Description text={h.description} />}

      {h.tags.length > 0 && (
        <ul aria-label="Теги" className="m-0 mt-4 flex list-none flex-wrap gap-2 p-0">
          {h.tags.map((t) => (
            <li key={t}>
              <Chip>{t}</Chip>
            </li>
          ))}
        </ul>
      )}

      {links.length > 0 && (
        <List title="Ссылки">
          {links.map((l, i) => {
            const host = hostOf(l.url)
            return (
              <Row
                key={`${i}-${l.url}`}
                href={l.url}
                title={l.label}
                subtitle={host && host !== l.label ? host : undefined}
                aria-label={l.label}
              />
            )
          })}
        </List>
      )}

      {h.cases.length > 0 && (
        <List title="Кейсы">
          {h.cases.map((c, i) => (
            <Row
              key={c.id ?? `${i}-${c.title}`}
              wrap
              title={c.title}
              subtitle={
                c.track || c.description ? (
                  <>
                    {c.track && <span className="block">Трек: {c.track}</span>}
                    {c.description && <span className="mt-0.5 block">{c.description}</span>}
                  </>
                ) : undefined
              }
              trailing={c.prize ? <span data-num className="whitespace-nowrap">{c.prize}</span> : undefined}
            />
          ))}
        </List>
      )}

      {h.stages.length > 0 && (
        <Section title="Этапы">
          <StageTimeline stages={h.stages} today={mskTodayIso(now)} />
        </Section>
      )}

      {captainOnly && <p className="mt-6 mb-0 px-1 text-footnote text-muted">{CAPTAIN_ONLY}</p>}

      {footer && (
        <SheetFooter error={footer === 'take-one' || footer === 'take-many' ? takeError : undefined}>
          {footer === 'take-one' && (
            <>
              <p className="m-0 text-center text-footnote text-muted">{intoTeam(captainTeams[0].name)}</p>
              <Button size="lg" block pending={take.isPending} onClick={() => take.mutate(captainTeams[0])}>
                {TAKE}
              </Button>
            </>
          )}
          {footer === 'take-many' && (
            <Button size="lg" block pending={take.isPending} onClick={() => setPicker('take')}>
              {TAKE_MANY}
            </Button>
          )}
          {footer === 'open-one' && (
            <PressLink
              to={`/p/${takenTeams[0].part.participation_id}`}
              className={`${buttonClass('secondary', 'lg')} w-full no-underline`}
            >
              {OPEN}
            </PressLink>
          )}
          {footer === 'open-many' && (
            <Button variant="secondary" size="lg" block onClick={() => setPicker('open')}>
              {OPEN_MANY}
            </Button>
          )}
          {footer === 'archived' && <p className="m-0 py-1 text-center text-footnote text-muted">{ARCHIVED_NOTE}</p>}
        </SheetFooter>
      )}

      <SelectSheet
        open={picker === 'take'}
        title={TAKE_TITLE}
        options={takeOptions}
        value={null}
        onChange={(teamId) => {
          const team = captainTeams.find((t) => t.id === teamId)
          if (team) take.mutate(team)
        }}
        onDisabledSelect={(teamId) => {
          const p = partOf(teamId)
          if (p) openPart(p.participation_id)
        }}
        onClose={() => setPicker(null)}
      />
      <SelectSheet
        open={picker === 'open'}
        title={OPEN_TITLE}
        options={openOptions}
        value={null}
        onChange={openPart}
        onClose={() => setPicker(null)}
      />
    </section>
  )
}

type TakeFooter = 'take-one' | 'take-many' | 'open-one' | 'open-many' | 'archived'

/**
 * Что в закреплённом низу у капитана (спека §3 «Уже взят»): есть команда без хака и хак в
 * Пуле — взять (одна команда — сразу, несколько — выбор, где взявшие недоступны); иначе —
 * открыть участие своих команд; архив без участий — подпись, почему взять нельзя.
 * Не капитан — низа нет.
 */
function takeFooter(status: string, captains: number, free: number, taken: number): TakeFooter | null {
  if (captains === 0) return null
  if (status === 'pool' && free > 0) return captains === 1 ? 'take-one' : 'take-many'
  if (taken === 1) return 'open-one'
  if (taken > 1) return 'open-many'
  return status === 'archived' ? 'archived' : null
}

/** Строка «В работе у «{команда}»» + чип статуса → участие. */
function InWorkRow({ part, team }: { part: TeamPart; team: TeamBrief | undefined }) {
  return (
    <Row
      to={`/p/${part.participation_id}`}
      leading={<TeamDot color={team?.color ?? 0} />}
      title={inWork(team?.name)}
      trailing={<Chip tone={STATUS_TONE[part.status]}>{STATUS_LABEL[part.status]}</Chip>}
    />
  )
}
