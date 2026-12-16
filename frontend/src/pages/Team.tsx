import { isDemo } from '../demo/session'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { DetailSkeleton, EmptyState, ErrorState, InlineError, ListSkeleton, useToast } from '../components/feedback'
import { IconCalendar, IconChat, IconGear, IconPlus, IconSearch, IconTeams } from '../components/icons'
import ChatSheet from '../components/ChatSheet'
import { Avatar, List, Row, SearchField, TeamDot } from '../components/list'
import Sheet, { SheetFooter, useSheet } from '../components/Sheet'
import { ConfirmSheet, SheetHeader } from '../components/sheets'
import { BackLink, Button, Chip, DetailTitle, Field, ScreenTitle, buttonClass, inputCls } from '../components/ui'
import { unwrap, useMe, useRefetchOnReturn } from '../lib/api'
import { STATUS_LABEL, STATUS_TONE, memberSubtitle, membersText, plural } from '../lib/format'
import { haptic } from '../lib/haptics'
import { SEARCH_MIN, matches } from '../lib/search'
import { useBackButton } from '../lib/telegram'

const TITLE = 'Команды'
const CREATE = 'Создать'
const SHEET_TITLE = 'Новая команда'
const NAME_LABEL = 'Название'
const NAME_HINT = 'Вы станете капитаном. Участников пригласите в управлении командой.'
const CREATED = 'Команда создана'
const EMPTY = {
  title: 'Вы пока не в команде',
  text: isDemo ? 'Создайте команду или примите приглашение здесь.' : 'Создайте свою или попросите капитана пригласить вас — приглашение придёт в бот и появится здесь.',
}
type PartStatus = components['schemas']['PartStatus']

const NOT_FOUND = { title: 'Ничего не нашли', text: 'Попробуйте другое слово.' }
const ACTIVE: [string, string, string] = ['хак', 'хака', 'хаков']

/** Подзаголовок строки команды: «4 участника» и «2 хака в работе» — два элемента с зазором,
 *  без «·»; второй — только когда в работе что-то есть. */
function TeamCounts({ t }: { t: { members_count: number; active_count: number } }) {
  const active = t.active_count ?? 0
  return (
    <span className="flex flex-wrap gap-x-3">
      <span>{membersText(t.members_count ?? 0)}</span>
      {active > 0 && (
        <span>
          {active} {plural(active, ACTIVE)} в работе
        </span>
      )}
    </span>
  )
}

/** Ждущие ответа приглашения в команды (R42): первой группой, «Принять» / «Отклонить» в строке. */
function MyInvitations() {
  const qc = useQueryClient()
  const invs = useQuery({
    queryKey: ['my-invitations'],
    queryFn: async () => unwrap(await api.GET('/api/me/invitations'), 'Не удалось загрузить приглашения'),
  })
  const answer = useMutation({
    mutationFn: async ({ id, accept }: { id: number; accept: boolean }) =>
      unwrap(
        await api.POST('/api/invitations/{invitation_id}', { params: { path: { invitation_id: id } }, body: { accept } }),
        'Не удалось ответить на приглашение',
      ),
    onSuccess: (_, { accept }) => {
      if (accept) haptic.success()
      qc.invalidateQueries({ queryKey: ['my-invitations'] })
      qc.invalidateQueries({ queryKey: ['me'] })
      qc.invalidateQueries({ queryKey: ['teams'] })
      if (accept) {
        // новичок сразу в составах хаков команды — у него появились дела и даты
        qc.invalidateQueries({ queryKey: ['my-actions'] })
        qc.invalidateQueries({ queryKey: ['my-calendar'] })
      }
    },
  })
  if (invs.error)
    return (
      <div className="mt-6">
        <InlineError error={invs.error} />
      </div>
    )
  if (!invs.data?.length) return null
  // спиннер — в нажатой кнопке, остальные ответы ждут
  const busy = (id: number, accept: boolean) =>
    answer.isPending && answer.variables.id === id && answer.variables.accept === accept
  return (
    <>
      <List title="Приглашения">
        {invs.data.map((i) => (
          <Row
            key={i.id}
            title={i.team_name}
            subtitle={`зовёт ${i.captain.display_name}`}
            trailing={
              <>
                <Button
                  variant="primary"
                  size="sm"
                  aria-label={`Принять приглашение в ${i.team_name}`}
                  pending={busy(i.id, true)}
                  disabled={answer.isPending && !busy(i.id, true)}
                  onClick={() => answer.mutate({ id: i.id, accept: true })}
                >
                  Принять
                </Button>
                <Button
                  variant="tertiary"
                  size="sm"
                  aria-label={`Отклонить приглашение в ${i.team_name}`}
                  pending={busy(i.id, false)}
                  disabled={answer.isPending && !busy(i.id, false)}
                  onClick={() => answer.mutate({ id: i.id, accept: false })}
                >
                  Отклонить
                </Button>
              </>
            }
          />
        ))}
      </List>
      {answer.error && (
        <div className="mt-2">
          <InlineError error={answer.error} />
        </div>
      )}
    </>
  )
}

/**
 * R41: суперадмин видит любые команды — кроме своих (они выше, в «Моих командах»). Без точки
 * цвета: `listTeams` отдаёт `TeamRef` без `color`. Управление — с экрана команды.
 */
function AllTeams({ own }: { own: ReadonlySet<number> }) {
  const [q, setQ] = useState('')
  const all = useQuery({
    queryKey: ['teams', 'all'],
    queryFn: async () => unwrap(await api.GET('/api/teams'), 'Не удалось загрузить команды'),
  })
  if (all.isPending) return <ListSkeleton rows={3} />
  if (all.error)
    return (
      <div className="mt-6">
        <InlineError error={all.error} />
      </div>
    )
  const others = all.data.filter((t) => !own.has(t.id))
  if (others.length === 0) return null
  // поиск — только когда поле видно: короткий список не фильтруется невидимым запросом
  const searchable = others.length > SEARCH_MIN
  const shown = searchable ? others.filter((t) => matches(q, t.name)) : others
  return (
    <List
      title="Все команды"
      search={searchable && <SearchField value={q} onChange={setQ} />}
      empty={
        shown.length === 0 && (
          <EmptyState
            icon={<IconSearch />}
            {...NOT_FOUND}
            action={{ label: 'Сбросить поиск', variant: 'secondary', onClick: () => setQ('') }}
          />
        )
      }
    >
      {shown.map((t) => (
        <Row key={t.id} to={`/teams/${t.id}`} title={t.name} subtitle={<TeamCounts t={t} />} />
      ))}
    </List>
  )
}

/** Новая команда: шторка по высоте содержимого, поле «Название», «Создать» в закреплённом низу.
 *  Успех — тост, переход в новую команду (экран со шторкой размонтируется). */
function CreateTeamSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const [name, setName] = useState('')
  const create = useMutation({
    mutationFn: async () =>
      unwrap(await api.POST('/api/teams', { body: { name: name.trim() } }), 'Не удалось создать команду'),
    onSuccess: (t) => {
      haptic.success()
      qc.invalidateQueries({ queryKey: ['me'] })
      qc.invalidateQueries({ queryKey: ['teams'] })
      toast.show({ kind: 'info', text: CREATED })
      navigate(`/teams/${t.id}`)
    },
  })
  return (
    <Sheet label={SHEET_TITLE} size="auto" dirty={name.trim() !== ''} locked={create.isPending} onClose={onClose}>
      <CreateTeamBody name={name} setName={setName} create={create} />
    </Sheet>
  )
}

function CreateTeamBody({
  name,
  setName,
  create,
}: {
  name: string
  setName: (v: string) => void
  create: { mutate: () => void; isPending: boolean; error: unknown }
}) {
  const formId = useId()
  const empty = name.trim() === ''
  return (
    <>
      <SheetHeader title={SHEET_TITLE} />
      <form
        id={formId}
        className="pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!empty && !create.isPending) create.mutate()
        }}
      >
        <Field label={NAME_LABEL} hint={NAME_HINT}>
          {({ id, describedBy }) => (
            <input
              id={id}
              aria-describedby={describedBy}
              className={inputCls}
              maxLength={200}
              enterKeyHint="done"
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
      </form>
      <SheetFooter error={create.error}>
        <Button type="submit" form={formId} variant="primary" size="lg" block disabled={empty} pending={create.isPending}>
          {CREATE}
        </Button>
      </SheetFooter>
    </>
  )
}

/** Команды: приглашения, мои команды, у суперадмина — все остальные; создание — в шторке. */
export function Teams() {
  useBackButton(null)
  const me = useMe()
  const [creating, setCreating] = useState(false)
  const own = useMemo(() => new Set(me.data?.teams.map((t) => t.id)), [me.data])

  let body
  if (me.isPending) body = <ListSkeleton />
  else if (me.error)
    body = <ErrorState title="Не удалось загрузить команды" error={me.error} onRetry={() => void me.refetch()} />
  else
    body = (
      <>
        <MyInvitations />
        {me.data.teams.length > 0 ? (
          <List title="Мои команды">
            {me.data.teams.map((t) => (
              <Row
                key={t.id}
                to={`/teams/${t.id}`}
                leading={<TeamDot color={t.color ?? 0} />}
                title={t.name}
                subtitle={<TeamCounts t={t} />}
                trailing={t.is_captain ? 'капитан' : undefined}
              />
            ))}
          </List>
        ) : (
          <EmptyState icon={<IconTeams />} {...EMPTY} action={{ label: 'Создать команду', onClick: () => setCreating(true) }} />
        )}
        {me.data.is_superadmin && <AllTeams own={own} />}
      </>
    )

  return (
    <section>
      <div className="mt-1 flex min-h-11 items-center justify-between gap-3">
        <ScreenTitle>{TITLE}</ScreenTitle>
        <Button variant="secondary" size="md" icon={<IconPlus />} className="shrink-0" onClick={() => setCreating(true)}>
          {CREATE}
        </Button>
      </div>
      {body}
      {creating && <CreateTeamSheet onClose={() => setCreating(false)} />}
    </section>
  )
}

const NO_HACKS_CAPTAIN = 'Хаков пока нет. Откройте хак в Пуле и нажмите «Взять в команду».'
const NO_HACKS_MEMBER = 'Хаков пока нет. Хаки в команду берёт капитан.'

/** Порядок хаков команды (спека §2): текущие сверху, прошлые внизу. */
const STATUS_ORDER: Record<PartStatus, number> = {
  participating: 0,
  proposed: 1,
  considering: 2,
  finished: 3,
  declined: 4,
}

const LEAVE = 'Покинуть команду'
const LEAVE_CONFIRM = {
  title: 'Покинуть команду?',
  text: (team: string) =>
    `Вы пропадёте из составов текущих хаков команды «${team}», ваши незакрытые дела по ним удалятся. История и медали останутся.`,
  confirmLabel: 'Покинуть',
}
const LEFT = (team: string) => `Вы вышли из команды «${team}»`
const CAPTAIN_LEAVE = {
  title: 'Сначала передайте капитанство',
  text: 'Капитан не может выйти из команды. Передайте капитанство другому участнику — потом сможете выйти.',
  action: 'Передать капитанство',
}
const SOLE_CAPTAIN = { text: 'Вы единственный участник команды — выйти из неё нельзя.', action: 'Понятно' }
/** После выхода: составы, дела, календарь и «уже взят» у хаков меняются вместе с командой. */
const AFTER_LEAVE = [['me'], ['teams'], ['my-actions'], ['my-calendar'], ['hackathon'], ['hackathons']] as const

/** Капитан выходит: сначала передать капитанство (→ управление), а если он один — выйти нельзя. */
function CaptainLeaveSheet({ teamId, alone, onClose }: { teamId: number; alone: boolean; onClose: () => void }) {
  return (
    <Sheet label={CAPTAIN_LEAVE.title} size="auto" onClose={onClose}>
      <CaptainLeaveBody teamId={teamId} alone={alone} />
    </Sheet>
  )
}

function CaptainLeaveBody({ teamId, alone }: { teamId: number; alone: boolean }) {
  const { close } = useSheet()
  const navigate = useNavigate()
  return (
    <>
      <div className="grid gap-2.5 pt-1.5 pb-2">
        <h2 className="m-0 text-title-2 text-ink">{CAPTAIN_LEAVE.title}</h2>
        <p className="m-0 text-body text-ink-2">{alone ? SOLE_CAPTAIN.text : CAPTAIN_LEAVE.text}</p>
      </div>
      <SheetFooter>
        {alone ? (
          <Button variant="primary" size="lg" block onClick={close}>
            {SOLE_CAPTAIN.action}
          </Button>
        ) : (
          <>
            <Button variant="primary" size="lg" block onClick={() => navigate(`/teams/${teamId}/manage`)}>
              {CAPTAIN_LEAVE.action}
            </Button>
            <Button variant="tertiary" size="lg" block onClick={close}>
              Отмена
            </Button>
          </>
        )}
      </SheetFooter>
    </>
  )
}

/**
 * «Покинуть команду» (спека §3): отдельной группой внизу экрана команды. Не капитан —
 * подтверждение → `DELETE` себя → «Команды» и тост; капитан — шторка про капитанство.
 */
function LeaveTeam({
  team,
  userId,
  isCaptain,
}: {
  team: Pick<components['schemas']['TeamDetail'], 'id' | 'name' | 'members'>
  userId: number
  isCaptain: boolean
}) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const leave = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.DELETE('/api/teams/{team_id}/members/{user_id}', {
          params: { path: { team_id: team.id, user_id: userId } },
        }),
        'Не удалось выйти из команды',
      ),
    onSuccess: () => {
      toast.show({ kind: 'info', text: LEFT(team.name) })
      navigate('/teams', { replace: true })
      // экран команды уже уходит: её кеш не нужен, при возврате — честный запрос, не старый состав
      qc.removeQueries({ queryKey: ['team', team.id] })
      for (const queryKey of AFTER_LEAVE) qc.invalidateQueries({ queryKey: [...queryKey] })
    },
  })
  return (
    <>
      <List aria-label={LEAVE}>
        <Row title={LEAVE} tone="destructive" onClick={() => setOpen(true)} />
      </List>
      {isCaptain ? (
        open && <CaptainLeaveSheet teamId={team.id} alone={team.members.length <= 1} onClose={() => setOpen(false)} />
      ) : (
        <ConfirmSheet
          open={open}
          title={LEAVE_CONFIRM.title}
          text={LEAVE_CONFIRM.text(team.name)}
          confirmLabel={LEAVE_CONFIRM.confirmLabel}
          pending={leave.isPending}
          error={leave.error}
          onConfirm={() => leave.mutate()}
          onCancel={() => {
            setOpen(false)
            leave.reset()
          }}
        />
      )}
    </>
  )
}

/** Команда: разделы строками (календарь, чат, управление), хаки по статусу, состав капитаном вверх.
 *  Приглашения — в управлении командой. */
export default function Team() {
  const id = Number(useParams().id)
  useBackButton('/teams')
  const me = useMe()
  const [chatOpen, setChatOpen] = useState(false)
  // вернулись из Telegram, где привязывали чат, — команда свежая
  useRefetchOnReturn(['team', id])
  const { data: t, isPending, error, refetch } = useQuery({
    queryKey: ['team', id],
    queryFn: async () =>
      unwrap(await api.GET('/api/teams/{team_id}', { params: { path: { team_id: id } } }), 'Не удалось загрузить команду'),
  })

  if (isPending)
    return (
      <section>
        <BackLink to="/teams">Команды</BackLink>
        <DetailSkeleton />
      </section>
    )
  // сбой фонового перезапроса при уже показанной команде — экран остаётся
  if (!t)
    return (
      <section>
        <BackLink to="/teams">Команды</BackLink>
        <ErrorState title="Не удалось загрузить команду" error={error} onRetry={() => void refetch()} backTo="/teams" />
      </section>
    )

  const isCaptain = me.data?.user.id === t.captain_id
  // суперадмин смотрит чужую команду — выходить ему не из чего
  const isMember = t.members.some((m) => m.id === me.data?.user.id)
  const canManage = isCaptain || !!me.data?.is_superadmin
  const hacks = [...t.participations].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status])
  const members = [...t.members].sort((a, b) => Number(b.id === t.captain_id) - Number(a.id === t.captain_id))

  return (
    <section>
      <BackLink to="/teams">Команды</BackLink>
      <DetailTitle>{t.name}</DetailTitle>
      <p className="mt-1 mb-0 text-subhead text-muted">
        {membersText(t.members.length)}
      </p>
      <List aria-label="Команда">
        <Row
          to={`/my?view=calendar&team=${id}`}
          leading={<IconCalendar />}
          title="Календарь команды"
        />
        {!isDemo && <Row
          leading={<IconChat />}
          title="Чат команды"
          trailing={t.has_chat ? 'привязан' : 'не привязан'}
          chevron
          onClick={() => setChatOpen(true)}
        />}
        {canManage && <Row to={`/teams/${id}/manage`} leading={<IconGear />} title="Управление командой" />}
      </List>
      <List
        title="Хаки"
        empty={
          hacks.length === 0 && (
            <div className="px-1">
              <p className="m-0 text-subhead text-muted">{isCaptain ? NO_HACKS_CAPTAIN : NO_HACKS_MEMBER}</p>
              {isCaptain && (
                <Link to="/" className={`${buttonClass('secondary', 'sm')} mt-3 no-underline`}>
                  Открыть Пул
                </Link>
              )}
            </div>
          )
        }
      >
        {hacks.map((p) => (
          <Row
            key={p.id}
            to={`/p/${p.id}`}
            title={p.hack_title}
            subtitle={
              <span className="mt-1 flex">
                <Chip tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Chip>
              </span>
            }
          />
        ))}
      </List>
      <List title="Состав" action={<span className="text-body text-muted tabular-nums">{t.members.length}</span>}>
        {members.map((m) => (
          <Row
            key={m.id}
            leading={<Avatar name={m.display_name} />}
            title={m.display_name}
            subtitle={memberSubtitle(m)}
            trailing={m.id === t.captain_id ? 'капитан' : undefined}
          />
        ))}
      </List>
      {me.data && isMember && <LeaveTeam team={t} userId={me.data.user.id} isCaptain={isCaptain} />}
      {chatOpen && <ChatSheet team={t} onClose={() => setChatOpen(false)} />}
    </section>
  )
}
