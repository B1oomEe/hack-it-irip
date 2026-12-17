import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { IconChevron, IconFlag } from '../components/icons'
import { Avatar } from '../components/list'
import { ConfirmSheet } from '../components/sheets'
import { Button, buttonClass } from '../components/ui'
import { chooseAgain, enter, resetDemo, restore, storedKey, watchSession, type Entry, type Profile } from './session'

const profiles = [
  { id: 'vera', name: 'Вера', role: 'Капитан', text: 'Распределяет материалы и подтверждает готовность.' },
  { id: 'maxim', name: 'Максим', role: 'Участник', text: 'Выполняет дела и добавляет ссылки на свои материалы.' },
] as const

function DemoBar({ entry }: { entry: Entry }) {
  const [reset, setReset] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  const { pathname, state } = useLocation()
  useLayoutEffect(() => {
    if (!state?.background) window.scrollTo(0, 0)
  }, [pathname, state])

  const name = profiles.find((p) => p.id === entry.profile)!.name
  return (
    <header className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-1 border-b border-rule px-3 py-2">
      <Button variant="secondary" size="sm" aria-label={`${name} · Сменить профиль`} onClick={chooseAgain}>
        {name} <span aria-hidden="true">⇄</span>
      </Button>
      <Link to={`/p/${entry.part_id}?case=${entry.case_id}`} className={`${buttonClass('tertiary', 'sm')} no-underline`}>
        К кейсу
      </Link>
      <button type="button" className="min-h-11 cursor-pointer px-1 text-footnote font-medium text-ink-2" onClick={() => setReset(true)}>
        Начать заново
      </button>
      <ConfirmSheet open={reset} title="Начать заново?" confirmLabel="Сбросить демо"
        text="Все изменения в вашей учебной команде удалятся для обеих вкладок. Других посетителей это не затронет."
        pending={pending} error={error} onCancel={() => { setError(undefined); setReset(false) }}
        onConfirm={() => {
          setPending(true)
          void resetDemo().catch((e) => { setError(e); setPending(false) })
        }} />
    </header>
  )
}

/** Не монтируем App, AuthGate и запросы данных до проверки сессии именно этой вкладки. */
export default function DemoGate({ children }: { children: ReactNode }) {
  const [key] = useState(storedKey)
  const [entry, setEntry] = useState<Entry>()
  const [pending, setPending] = useState<Profile | 'restore' | null>(key ? 'restore' : null)
  const [error, setError] = useState<string>()
  const [ended, setEnded] = useState(false)

  useEffect(() => {
    if (!key) return
    let live = true
    void restore(key).then((session) => { if (live) setEntry(session) })
      .catch((e) => { if (live) setError(e.message) })
      .finally(() => { if (live) setPending(null) })
    return () => { live = false }
  }, [key])
  useEffect(() => {
    if (entry) return watchSession(entry, () => setEnded(true))
  }, [entry])

  async function select(profile: Profile) {
    if (pending) return
    setPending(profile)
    setError(undefined)
    try { setEntry(await enter(profile)) }
    catch (e) { setError((e as Error).message) }
    finally { setPending(null) }
  }

  if (entry && !ended) return <><DemoBar entry={entry} />{children}</>
  return (
    <main className="mx-auto grid min-h-dvh max-w-lg content-center gap-6 px-5 py-10">
      <div className="flex items-center gap-2 text-headline">
        <IconFlag className="text-accent-text" /> ХАК ИТ <span className="text-subhead font-normal text-muted">Демо</span>
      </div>
      {ended || key ? (
        <section className="grid gap-4">
          <h1 className="m-0 text-title-1">{pending ? 'Открываем команду…' : 'Вернуться в демо'}</h1>
          {!pending && <>
            <p className="m-0 text-body" role="alert">{error ?? 'Сессия истекла или команда сброшена в другой вкладке.'}</p>
            {storedKey() && <Button onClick={() => window.location.reload()}>Повторить</Button>}
            <Button variant="secondary" onClick={chooseAgain}>Выбрать профиль</Button>
          </>}
        </section>
      ) : <>
        <section>
          <h1 className="m-0 text-display">Выберите профиль</h1>
          <p className="mt-3 mb-0 text-body text-ink-2">Подготовьте «Северный ветер» к сдаче проекта. Откройте демо во второй вкладке, чтобы работать за обоих.</p>
        </section>
        <div className="overflow-hidden rounded-(--radius-card) bg-surface shadow-(--shadow-lift) outline outline-edge">
          {profiles.map(({ id, role, name, text }) => (
            <button type="button" key={id} disabled={!!pending} aria-busy={pending === id}
              className="flex w-full cursor-pointer items-center gap-3 border-t border-rule px-4 py-5 text-left first:border-none hover:bg-fill focus-visible:-outline-offset-2 active:bg-fill-press disabled:opacity-60"
              onClick={() => void select(id)}>
              <Avatar name={name} />
              <span className="min-w-0 flex-1">
                <span className="block text-title-3">{role} · {name}</span>
                <span className="mt-1 block text-subhead text-ink-2">{pending === id ? 'Открываем команду…' : text}</span>
              </span>
              <IconChevron aria-hidden="true" className="shrink-0 text-muted" />
            </button>
          ))}
        </div>
        {error && <p role="alert" className="m-0 text-subhead text-accent-text">{error}</p>}
        <p className="m-0 text-footnote text-muted">Учебные данные хранятся 2 часа. Не вводите личные данные. Уведомления, импорт и отправка заявок отключены.</p>
      </>}
    </main>
  )
}
