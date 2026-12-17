import { isDemo } from '../demo/session'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, fetchKeepalive } from '../api/client'
import type { components } from '../api/schema'
import ChatSheet from '../components/ChatSheet'
import { DetailSkeleton, ErrorState, InlineError, ListSkeleton, useToast } from '../components/feedback'
import { IconCheck, IconMore } from '../components/icons'
import { Avatar, List, Row, SearchField } from '../components/list'
import Sheet, { SheetFooter, useSheet } from '../components/Sheet'
import { ActionSheet, ConfirmSheet, SheetHeader } from '../components/sheets'
import { BackLink, Button, DetailTitle, Field, IconButton, Overline, SheetTitle, inputCls } from '../components/ui'
import { ApiError, humanError, unwrap, useMe, useRefetchOnReturn } from '../lib/api'
import { useDeferredAction } from '../lib/defer'
import { memberSubtitle } from '../lib/format'
import { haptic } from '../lib/haptics'
import { matches } from '../lib/search'
import { useBackButton } from '../lib/telegram'

type TeamDetail = components['schemas']['TeamDetail']
type Member = TeamDetail['members'][number]

const TITLE = 'Управление'
const INVITE = 'Пригласить'
const WAITING = 'Ждут ответа'
const WAITING_SUB = 'ждёт ответа'
const WAITING_NO_BOT = 'не запустил бота — получит приглашение после /start'
const CANCEL_INVITE = 'Отменить'
const INVITE_CANCELLED = 'Приглашение отменено'
const MAKE_CAPTAIN = 'Сделать капитаном'
const REMOVE = 'Убрать из команды'
const INVITE_TITLE = 'Пригласить в команду'
const INVITE_SEARCH = 'Имя или @username'
const INVITED = 'Приглашён'
const ALL_IN = 'Все из вайтлиста уже в команде или приглашены.'
const NOBODY = 'Никого не нашли. Если человека нет в вайтлисте, попросите суперадмина добавить его.'
const NAME = 'Название'
const RENAME_TITLE = 'Название команды'
const SAVE = 'Сохранить'
const RENAMED = 'Название сохранено'

/** Подтверждения разрушительных действий (спека §5) и итог в тосте. */
const CONFIRM = {
  remove: {
    title: 'Убрать из команды?',
    text: (name: string) =>
      `${name} пропадёт из составов текущих хаков команды, незакрытые дела этого участника по ним удалятся. История и медали останутся.`,
    confirmLabel: 'Убрать',
    done: (name: string) => `${name} больше не в команде`,
  },
  transfer: {
    title: 'Передать капитанство?',
    text: (name: string) => `Капитаном станет ${name}. Управлять командой и участиями сможет только новый капитан.`,
    confirmLabel: 'Передать',
    done: (name: string) => `Капитан теперь — ${name}`,
  },
} as const

type Confirm = { kind: keyof typeof CONFIRM; member: Member }

/** Пригласить из вайтлиста: поиск по имени и @username, «Пригласить» в строке → «Приглашён». */
function InviteSheet({ team, onClose }: { team: TeamDetail; onClose: () => void }) {
  return (
    <Sheet label={INVITE_TITLE} size="tall" onClose={onClose}>
      <InviteBody team={team} />
    </Sheet>
  )
}

function InviteBody({ team }: { team: TeamDetail }) {
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  // приглашённые из этой шторки: команда перезапросится и они станут «ждущими», но строка
  // остаётся на месте с «Приглашён» — видно, что получилось
  const [invited, setInvited] = useState<ReadonlySet<number>>(() => new Set())
  const users = useQuery({
    queryKey: ['users'],
    queryFn: async () => unwrap(await api.GET('/api/users'), 'Не удалось загрузить пользователей'),
  })
  const invite = useMutation({
    mutationFn: async (user_id: number) =>
      unwrap(
        await api.POST('/api/teams/{team_id}/invitations', { params: { path: { team_id: team.id } }, body: { user_id } }),
        'Не удалось пригласить',
      ),
    onSuccess: (_, user_id) => {
      haptic.success()
      setInvited((s) => new Set(s).add(user_id))
      qc.invalidateQueries({ queryKey: ['team', team.id] })
    },
  })

  const memberIds = new Set(team.members.map((m) => m.id))
  const waitingIds = new Set(team.invitations.filter((i) => i.status === 'pending').map((i) => i.user.id))
  const pool = (users.data ?? []).filter((u) => !memberIds.has(u.id) && (!waitingIds.has(u.id) || invited.has(u.id)))
  const shown = pool.filter((u) => matches(q, u.display_name, u.username))
  const allIn = users.isSuccess && pool.length === 0

  let body
  if (users.isPending) body = <ListSkeleton rows={3} avatar />
  else if (users.error)
    body = (
      <div className="mt-4">
        <InlineError error={users.error} />
      </div>
    )
  else if (allIn) body = <p className="mt-4 mb-0 px-1 text-subhead text-muted">{ALL_IN}</p>
  else
    body = (
      <>
        {invite.error != null && (
          <div className="mt-4">
            <InlineError error={invite.error} />
          </div>
        )}
        <List
          aria-label="Кого пригласить"
          empty={shown.length === 0 && <p className="m-0 px-1 text-subhead text-muted">{NOBODY}</p>}
        >
          {shown.map((u) => {
            const done = invited.has(u.id)
            const busy = invite.isPending && invite.variables === u.id
            return (
              <Row
                key={u.id}
                leading={<Avatar name={u.display_name} />}
                title={u.display_name}
                subtitle={u.username ? `@${u.username}` : undefined}
                trailing={
                  done ? (
                    <Button variant="secondary" size="sm" disabled icon={<IconCheck />} aria-label={`${INVITED}: ${u.display_name}`}>
                      {INVITED}
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`${INVITE} ${u.display_name}`}
                      pending={busy}
                      disabled={invite.isPending && !busy}
                      onClick={() => invite.mutate(u.id)}
                    >
                      {INVITE}
                    </Button>
                  )
                }
              />
            )
          })}
        </List>
      </>
    )

  return (
    <>
      <SheetTitle>{INVITE_TITLE}</SheetTitle>
      {!allIn && (
        <div className="mt-4">
          <SearchField value={q} onChange={setQ} placeholder={INVITE_SEARCH} autoFocus />
        </div>
      )}
      {body}
    </>
  )
}

/** Ошибка, которую исправляют в самом поле: имя занято (409) или пусто (422) — под полем;
 *  остальное (сеть, сервер) — в закреплённом низу шторки. */
function isFieldError(e: unknown): boolean {
  return e instanceof ApiError && (e.kind === 'conflict' || e.kind === 'invalid')
}

/** Переименовать команду: шторка `auto`, поле с текущим именем, «Сохранить» — когда имя
 *  изменилось и не пустое. Начатая правка — `dirty`. Успех — тост, шторка уезжает. */
function RenameSheet({ team, onClose }: { team: TeamDetail; onClose: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [name, setName] = useState(team.name)
  const [saved, setSaved] = useState(false)
  const rename = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.PATCH('/api/teams/{team_id}', { params: { path: { team_id: team.id } }, body: { name: name.trim() } }),
        'Не удалось переименовать команду',
      ),
    onSuccess: () => {
      haptic.success()
      qc.invalidateQueries({ queryKey: ['team', team.id] })
      qc.invalidateQueries({ queryKey: ['me'] })
      // список «Все команды» суперадмина
      qc.invalidateQueries({ queryKey: ['teams'] })
      toast.show({ kind: 'info', text: RENAMED })
      setSaved(true)
    },
  })
  const changed = name.trim() !== '' && name.trim() !== team.name
  return (
    <Sheet label={RENAME_TITLE} size="auto" dirty={!saved && name.trim() !== team.name} locked={rename.isPending} onClose={onClose}>
      <RenameBody
        name={name}
        setName={(v) => {
          setName(v)
          // правка снимает прошлую ошибку
          if (rename.error) rename.reset()
        }}
        changed={changed}
        saved={saved}
        rename={rename}
      />
    </Sheet>
  )
}

function RenameBody({
  name,
  setName,
  changed,
  saved,
  rename,
}: {
  name: string
  setName: (v: string) => void
  changed: boolean
  saved: boolean
  rename: { mutate: () => void; isPending: boolean; error: unknown }
}) {
  const { close } = useSheet()
  const formId = useId()
  // закрыть — после того как шторка увидела снятый `dirty`
  useEffect(() => {
    if (saved) close()
  }, [saved, close])
  const fieldError = isFieldError(rename.error) ? humanError(rename.error) : undefined
  return (
    <>
      <SheetHeader title={RENAME_TITLE} />
      <form
        id={formId}
        noValidate
        className="pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (changed && !rename.isPending) rename.mutate()
        }}
      >
        <Field label={NAME} error={fieldError}>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              aria-describedby={describedBy}
              aria-invalid={invalid}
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
      <SheetFooter error={fieldError ? null : rename.error}>
        <Button type="submit" form={formId} variant="primary" size="lg" block disabled={!changed} pending={rename.isPending}>
          {SAVE}
        </Button>
      </SheetFooter>
    </>
  )
}

/** Управление командой: название и чат, состав с «⋯» у участника, приглашение в шторке, ждущие
 *  ответа с отменой через «Вернуть». Ошибки — в подтверждении, в шторке или тостом. */
export default function TeamManage() {
  const id = Number(useParams().id)
  useBackButton(`/teams/${id}`)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const defer = useDeferredAction()
  const me = useMe()
  const [menu, setMenu] = useState<Member | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [inviting, setInviting] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  // вернулись из Telegram, где привязывали чат, — команда свежая
  useRefetchOnReturn(['team', id])
  // отменённые приглашения, чей запрос ещё ждёт тоста «Вернуть»
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set())
  const team = useQuery({
    queryKey: ['team', id],
    queryFn: async () =>
      unwrap(await api.GET('/api/teams/{team_id}', { params: { path: { team_id: id } } }), 'Не удалось загрузить команду'),
  })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['team', id] })
    qc.invalidateQueries({ queryKey: ['me'] })
  }
  const act = useMutation({
    mutationFn: async ({ kind, member }: Confirm) => {
      if (kind === 'remove')
        unwrap(
          await api.DELETE('/api/teams/{team_id}/members/{user_id}', { params: { path: { team_id: id, user_id: member.id } } }),
          'Не удалось убрать участника',
        )
      else
        unwrap(
          await api.POST('/api/teams/{team_id}/captain', { params: { path: { team_id: id } }, body: { user_id: member.id } }),
          'Не удалось передать капитанство',
        )
    },
    onSuccess: (_, { kind, member }) => {
      setConfirm(null)
      refresh()
      toast.show({ kind: 'info', text: CONFIRM[kind].done(member.display_name) })
      // передал капитанство — управлять больше нельзя (суперадмин остаётся)
      if (kind === 'transfer' && !me.data?.is_superadmin) navigate(`/teams/${id}`, { replace: true })
    },
  })

  const unhide = (invId: number) =>
    setHidden((s) => {
      const next = new Set(s)
      next.delete(invId)
      return next
    })

  const cancelInvite = async (invId: number) => {
    try {
      unwrap(
        await api.DELETE('/api/invitations/{invitation_id}', { params: { path: { invitation_id: invId } } }),
        'Не удалось отменить приглашение',
      )
    } catch (e) {
      unhide(invId)
      toast.show({ kind: 'error', text: humanError(e) })
    }
    qc.invalidateQueries({ queryKey: ['team', id] })
  }

  // сбой фонового перезапроса при уже показанной команде — экран остаётся
  if (!team.data)
    return (
      <section>
        <BackLink to={`/teams/${id}`}>Команда</BackLink>
        {team.isPending ? (
          <DetailSkeleton />
        ) : (
          <ErrorState
            title="Не удалось загрузить команду"
            error={team.error}
            onRetry={() => void team.refetch()}
            backTo={`/teams/${id}`}
          />
        )}
      </section>
    )

  const t = team.data
  const members = [...t.members].sort((a, b) => Number(b.id === t.captain_id) - Number(a.id === t.captain_id))
  const waiting = t.invitations.filter((i) => i.status === 'pending' && !hidden.has(i.id))
  const c = confirm && CONFIRM[confirm.kind]

  return (
    <section>
      <BackLink to={`/teams/${id}`}>{t.name}</BackLink>
      <Overline>{t.name}</Overline>
      <DetailTitle>{TITLE}</DetailTitle>
      <List title="Команда">
        <Row
          title={NAME}
          trailing={<span className="block max-w-48 truncate">{t.name}</span>}
          chevron
          onClick={() => setRenaming(true)}
        />
        {!isDemo && <Row title="Чат" trailing={t.has_chat ? 'привязан' : 'не привязан'} chevron onClick={() => setChatOpen(true)} />}
      </List>
      <List title="Состав">
        {members.map((m) => (
          <Row
            key={m.id}
            leading={<Avatar name={m.display_name} />}
            title={m.display_name}
            subtitle={memberSubtitle(m)}
            trailing={
              m.id === t.captain_id ? (
                'капитан'
              ) : (
                <IconButton label={`Действия: ${m.display_name}`} icon={<IconMore />} onClick={() => setMenu(m)} />
              )
            }
          />
        ))}
        <Row tone="action" title={INVITE} onClick={() => setInviting(true)} />
      </List>
      {waiting.length > 0 && (
        <List title={WAITING}>
          {waiting.map((i) => (
            <Row
              key={i.id}
              title={i.user.display_name}
              subtitle={isDemo || i.user.has_started_bot ? WAITING_SUB : WAITING_NO_BOT}
              trailing={
                <Button
                  variant="tertiary"
                  size="sm"
                  aria-label={`Отменить приглашение ${i.user.display_name}`}
                  onClick={() =>
                    defer({
                      key: `invitation-${i.id}`,
                      text: INVITE_CANCELLED,
                      hide: () => setHidden((s) => new Set(s).add(i.id)),
                      restore: () => unhide(i.id),
                      commit: () => void cancelInvite(i.id),
                      commitKeepalive: () => {
                        fetchKeepalive('DELETE', `/api/invitations/${i.id}`).catch(() => {})
                      },
                    })
                  }
                >
                  {CANCEL_INVITE}
                </Button>
              }
            />
          ))}
        </List>
      )}

      <ActionSheet
        open={menu !== null}
        title={menu?.display_name}
        actions={
          menu
            ? [
                { label: MAKE_CAPTAIN, onSelect: () => setConfirm({ kind: 'transfer', member: menu }) },
                { label: REMOVE, destructive: true, onSelect: () => setConfirm({ kind: 'remove', member: menu }) },
              ]
            : []
        }
        onClose={() => setMenu(null)}
      />
      {confirm && c && (
        <ConfirmSheet
          open
          title={c.title}
          text={c.text(confirm.member.display_name)}
          confirmLabel={c.confirmLabel}
          pending={act.isPending}
          error={act.error}
          onConfirm={() => act.mutate(confirm)}
          onCancel={() => {
            setConfirm(null)
            act.reset()
          }}
        />
      )}
      {inviting && <InviteSheet team={t} onClose={() => setInviting(false)} />}
      {renaming && <RenameSheet team={t} onClose={() => setRenaming(false)} />}
      {chatOpen && <ChatSheet team={t} onClose={() => setChatOpen(false)} />}
    </section>
  )
}
