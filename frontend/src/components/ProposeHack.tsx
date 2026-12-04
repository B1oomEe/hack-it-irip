import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { unwrap } from '../lib/api'
import { emptyDraft } from '../lib/draft'
import { plural } from '../lib/format'
import { haptic } from '../lib/haptics'
import { aiFilledKeys, FILL_FIELDS, filledCount, IMPORT_TIMEOUT_MS, POLL_MS, prefersReducedMotion } from '../lib/importFill'
import { clearDraft, loadDraft, saveDraft } from '../lib/proposeDraft'
import type { SavedDraft } from '../lib/proposeDraft'
import DraftForm from './DraftForm'
import { InlineError } from './feedback'
import { IconAlert, IconSent } from './icons'
import { ImportFill, ImportSteps } from './ImportProgress'
import { List, Row } from './list'
import { SheetFooter, useSheet } from './Sheet'
import { Button, Field, FillBadge, inputCls } from './ui'

type Draft = components['schemas']['HackathonDraft']
type Dup = components['schemas']['DuplicateOut']

const TIMEOUT_TEXT = 'Не удалось разобрать ссылку — заполните вручную'
/** Общий текст сбоя разбора с сервера (`importer.jobs.FAILED_TEXT`): подробностей в нём нет. */
const GENERIC_FAILED = 'Не удалось разобрать ссылку'
const NEED_URL = 'Сначала вставьте ссылку на анонс, по ней хак узнаётся в пуле.'
const CLOSED_WARNING = 'Регистрация, похоже, уже закрыта — хак сразу уйдёт в архив'
const WARNINGS_INTRO = 'Проверьте анонс — в каталог попадают только живые командные хакатоны с регистрацией у организатора.'
const DUPS_TITLE = 'Похоже, уже есть в пуле'
const DRAFT_TITLE = 'Есть неотправленный черновик'
const SENT_TITLE = 'Хак отправлен'
const SENT_TEXT = 'Соберём досье — хак появится в Пуле и придёт всем в бот.'
const SENT_NO_REG_TEXT = 'Без ссылки на регистрацию у организатора хак сначала посмотрит админ.'
const SENT_CLOSED_TEXT = 'Регистрация уже закрыта — хак сразу уйдёт в архив.'
/** Замечание импорта о ссылке регистрации (`importer.quality`): «не нашлось», «на агрегатор». */
const REG_WARNING_RE = /ссылк\S* на регистрацию/i
/** 409 при отправке ссылки архивного хака: «Этот хакатон уже есть в архиве: /hackathons/{id}». */
const ARCHIVED_RE = /^(.*?):?\s*\/hackathons\/(\d+)\s*$/
/** Черновик пишется в хранилище не чаще раза в полсекунды. */
const SAVE_DEBOUNCE_MS = 500

type Job = { id: number; url: string; startedAt: number; run: number }
type JobOut = components['schemas']['ImportJobOut']
type FormState = { draft: Draft; aiFilled?: Set<keyof Draft>; key: number }
type Sent = { id: number; text: string }

/** Ошибка отправки; ссылка на архивный хак (409) — отдельной ссылкой, не путём в тексте. */
function archivedLink(e: Error | null): { text: string; id: string } | null {
  const m = e ? ARCHIVED_RE.exec(e.message) : null
  return m ? { text: m[1], id: m[2] } : null
}

type Props = {
  /** «Готово» после отправки; по умолчанию — закрыть шторку, в которой форма. */
  onClose?: () => void
  /** `state` ссылок на хаки (похожие, архивный, «Открыть хак»): `{ background }` — хак шторкой
   *  поверх Пула, а не отдельным экраном. */
  linkState?: unknown
}

/** «Предложить хак» — содержимое шторки «Новый хак» (`/propose`). Шаг «Ссылка»: поле и
 *  «Загрузить» / «Заполнить вручную» в закреплённом низу → разбор (`startImport`, опрос
 *  `getImport`) с шагами и заготовкой формы → поля заполняются по очереди → «Форма»: `DraftForm`
 *  с метками «✦ ИИ»/«вручную», «Добавить в каталог» внизу → «Хак отправлен» с «Готово»,
 *  «Предложить ещё» и «Открыть хак». Форму можно заполнить и вручную (импорт лишь заполняет её,
 *  §7); ссылка нужна всегда — по ней хак узнаётся в пуле. Задача, зависшая дольше
 *  IMPORT_TIMEOUT_MS (web перезапустился посреди разбора), считается сбоем. Открытая форма —
 *  черновик на устройстве (`lib/proposeDraft`): при новом открытии его можно продолжить. */
export default function ProposeHack({ onClose, linkState }: Props) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const sheet = useSheet()
  const close = onClose ?? sheet.close
  const urlFormId = useId()
  const draftFormId = useId()
  const [url, setUrl] = useState('')
  const [job, setJob] = useState<Job | null>(null)
  const [fill, setFill] = useState<Draft | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [dups, setDups] = useState<Dup[]>([])
  const [closed, setClosed] = useState(false)
  const [warnings, setWarnings] = useState<string[]>([])
  const [error, setError] = useState<Error | null>(null)
  const [detail, setDetail] = useState('')
  const [invalid, setInvalid] = useState<string | null>(null)
  const [sent, setSent] = useState<Sent | null>(null)
  const [needUrl, setNeedUrl] = useState(false)
  const [saved, setSaved] = useState<SavedDraft | null>(loadDraft)
  // номер попытки: ответ устаревшего «Загрузить» (после «вручную» или нового «Загрузить») игнорируется
  const run = useRef(0)
  const handled = useRef<Job | null>(null)

  // --- черновик: последняя форма и ссылка, запись с дебаунсом, при уходе — сразу ---
  const latest = useRef<{ url: string; draft: Draft | null }>({ url: '', draft: null })
  const saveTimer = useRef<number | null>(null)
  const cancelSave = () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = null
  }
  const flushSave = () => {
    cancelSave()
    const { url: u, draft } = latest.current
    if (draft) saveDraft({ url: u, draft })
  }
  const scheduleSave = () => {
    cancelSave()
    saveTimer.current = window.setTimeout(flushSave, SAVE_DEBOUNCE_MS)
  }
  const flushNow = useRef(flushSave)
  useEffect(() => {
    flushNow.current = flushSave
  })
  // закрыли шторку посреди ввода — последние буквы не теряются
  useEffect(() => () => flushNow.current(), [])

  const changeUrl = (v: string) => {
    setUrl(v)
    latest.current = { ...latest.current, url: v }
    if (latest.current.draft) scheduleSave()
  }
  const changeDraft = (d: Draft) => {
    latest.current = { ...latest.current, draft: d }
    scheduleSave()
  }

  const submit = useMutation({
    mutationFn: async (d: Draft) =>
      unwrap(
        await api.POST('/api/hackathons', { body: { draft: d, source_url: url.trim() } }),
        'Не удалось отправить хак',
      ),
    onSuccess: (h, d) => {
      // отправлено — черновик больше не нужен (и отложенная запись его не вернёт)
      cancelSave()
      latest.current = { url: '', draft: null }
      clearDraft()
      haptic.success()
      const reg = (d.registration_url ?? '').trim()
      // замечание импорта о ссылке регистрации в силе, пока её не исправили в форме
      const flagged = warnings.some((w) => REG_WARNING_RE.test(w)) && reg === (form?.draft.registration_url ?? '').trim()
      setSent({ id: h.id, text: closed ? SENT_CLOSED_TEXT : !reg || flagged ? SENT_NO_REG_TEXT : SENT_TEXT })
      setForm(null)
      qc.invalidateQueries({ queryKey: ['hackathons'] })
    },
  })

  const openForm = (draft: Draft, aiFilled?: Set<keyof Draft>) =>
    setForm((f) => ({ draft, aiFilled, key: (f?.key ?? 0) + 1 }))
  const reset = () => {
    run.current += 1
    // форма закрывается: отложенная запись — сейчас, дальше правка ссылки черновик не трогает
    flushSave()
    latest.current = { url: latest.current.url, draft: null }
    setJob(null)
    setFill(null)
    setForm(null)
    setDups([])
    setClosed(false)
    setWarnings([])
    setError(null)
    setDetail('')
    setInvalid(null)
    setSaved(null)
    submit.reset()
  }
  /** Сбой разбора: текст (и подробность от сервера) и пустая форма с источником — заполнить вручную. */
  const fallback = (source: string, e: Error, why = '') => {
    reset()
    setError(e)
    setDetail(why)
    openForm(emptyDraft(source))
  }

  /** Итог задачи — один раз на задачу и только для текущей попытки. */
  const settle = (j: Job, r: JobOut) => {
    if (r.status === 'running' || j.run !== run.current || handled.current === j) return
    handled.current = j
    if (r.status === 'failed') {
      // текст сбоя — тот же, что у таймаута; причина с сервера (если есть) — строкой ниже
      fallback(j.url, new Error(TIMEOUT_TEXT), r.error && r.error !== GENERIC_FAILED ? r.error : '')
      return
    }
    const draft = r.draft ?? emptyDraft(j.url)
    setDups(r.duplicates)
    setClosed(r.registration_closed)
    setWarnings(r.warnings)
    if (prefersReducedMotion()) {
      // без движения — поля просто появляются
      setJob(null)
      haptic.tick()
      openForm(draft, aiFilledKeys(draft))
    } else {
      setFill(draft)
    }
  }

  const poll = useQuery({
    queryKey: ['importJob', job?.id],
    queryFn: async () => {
      const j = job!
      const r = unwrap(
        await api.GET('/api/import-jobs/{job_id}', { params: { path: { job_id: j.id } } }),
        'Не удалось узнать, как идёт разбор',
      )
      settle(j, r)
      return r
    },
    enabled: job !== null,
    // опрашиваем, пока задача идёт (и пока ответа нет — сбой сети не обрывает опрос раньше таймаута)
    refetchInterval: (q) => (q.state.data && q.state.data.status !== 'running' ? false : POLL_MS),
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  })
  const data = job ? poll.data : undefined
  const pending = job !== null && (!data || data.status === 'running')

  // таймаут — от старта задачи по часам фронта, не по числу опросов
  const fallbackNow = useRef(fallback)
  useEffect(() => {
    fallbackNow.current = fallback
  })
  useEffect(() => {
    if (!job || !pending) return
    const t = window.setTimeout(
      () => fallbackNow.current(job.url, new Error(TIMEOUT_TEXT)),
      Math.max(0, job.startedAt + IMPORT_TIMEOUT_MS - Date.now()),
    )
    return () => window.clearTimeout(t)
  }, [job, pending])

  const start = useMutation({
    mutationFn: async (v: { url: string; run: number; startedAt: number }) =>
      unwrap(await api.POST('/api/import-jobs', { body: { url: v.url } }), 'Не удалось разобрать ссылку'),
    onSuccess: (r, v) => {
      if (v.run !== run.current) return
      setJob({ id: r.id, url: v.url, startedAt: v.startedAt, run: v.run })
    },
    onError: (e, v) => {
      if (v.run !== run.current) return
      fallback(v.url, e)
    },
  })
  /** Ссылка пустая — ошибка у поля, дальше не идём. */
  const requireUrl = () => {
    const ok = url.trim() !== ''
    setNeedUrl(!ok)
    return ok
  }
  const load = () => {
    if (!requireUrl()) return
    reset()
    start.mutate({ url: url.trim(), run: run.current, startedAt: Date.now() })
  }
  const manual = () => {
    if (!requireUrl()) return
    reset()
    openForm(emptyDraft(url.trim()))
  }
  const more = () => {
    reset()
    setSent(null)
    setUrl('')
    setNeedUrl(false)
  }
  const resume = (d: SavedDraft) => {
    reset()
    setNeedUrl(false)
    setUrl(d.url)
    latest.current = { url: d.url, draft: d.draft }
    openForm(d.draft)
  }
  const startOver = () => {
    clearDraft()
    setSaved(null)
  }

  if (sent)
    return (
      <>
        <div className="grid justify-items-center gap-2 px-3 pt-16 pb-6 text-center">
          <IconSent className="size-16 text-ink" />
          <div role="status" className="mt-2 grid gap-2">
            <h2 className="m-0 text-title-2">{SENT_TITLE}</h2>
            <p className="m-0 text-body text-pretty text-ink-2">{sent.text}</p>
          </div>
        </div>
        {/* низ успеха — спека §2: «Готово», «Предложить ещё», `tertiary` «Открыть хак» */}
        <SheetFooter key="sent">
          <Button variant="primary" size="lg" block onClick={close}>
            Готово
          </Button>
          <Button variant="secondary" size="lg" block onClick={more}>
            Предложить ещё
          </Button>
          <Button
            variant="tertiary"
            size="lg"
            block
            onClick={() => navigate(`/hackathons/${sent.id}`, { replace: true, state: linkState })}
          >
            Открыть хак
          </Button>
        </SheetFooter>
      </>
    )

  const idle = !job && !form && !error && !start.isPending
  const result = fill !== null || (form !== null && form.aiFilled !== undefined)
  const filled = form?.aiFilled ? filledCount(form.aiFilled) : 0
  const archived = archivedLink(submit.error)
  return (
    <>
      {saved && idle && (
        <div className="mb-3 grid gap-2 rounded-(--radius-inner) bg-fill px-3 py-2.5">
          <p className="m-0 text-subhead font-semibold text-ink">{DRAFT_TITLE}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" className="bg-surface" onClick={() => resume(saved)}>
              Продолжить
            </Button>
            <Button variant="tertiary" size="sm" onClick={startOver}>
              Начать заново
            </Button>
          </div>
        </div>
      )}
      <form
        id={urlFormId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          load()
        }}
      >
        <Field
          label="Ссылка на анонс"
          error={needUrl ? NEED_URL : undefined}
          hint={
            idle && !needUrl ? (
              <span className="text-pretty">
                <FillBadge ai plain /> заполнит поля, отмеченные значком. Остальное — вручную.
              </span>
            ) : undefined
          }
        >
          {(c) => (
            <div className="flex items-center gap-2">
              <input
                id={c.id}
                aria-describedby={c.describedBy}
                aria-invalid={c.invalid}
                className={inputCls}
                type="url"
                inputMode="url"
                autoComplete="url"
                placeholder="https://…"
                value={url}
                onChange={(e) => changeUrl(e.target.value)}
              />
              {/* форма уже открыта — загрузить ссылку заново можно прямо у поля */}
              {form && (
                <Button type="submit" variant="secondary" size="md" className="shrink-0" pending={start.isPending}>
                  Загрузить
                </Button>
              )}
            </div>
          )}
        </Field>
      </form>
      {error && (
        <div className="mt-1 grid gap-1.5">
          <InlineError error={error} />
          {detail && <p className="m-0 px-1 text-footnote text-muted">{detail}</p>}
          {!error.message.includes('вручную') && (
            <p className="m-0 px-1 text-footnote text-muted">Заполните форму ниже вручную.</p>
          )}
        </div>
      )}
      {job && (
        <ImportSteps
          key={`steps-${job.id}`}
          step={data?.step ?? null}
          done={data?.steps_done ?? []}
          finished={data?.status === 'done'}
          startedAt={job.startedAt}
        />
      )}
      {result && closed && (
        <p className="mt-3 mb-0 rounded-(--radius-inner) bg-accent-soft px-3 py-2.5 text-subhead text-accent-text">
          {CLOSED_WARNING}
        </p>
      )}
      {result && warnings.length > 0 && (
        <div
          role="note"
          aria-label="Замечания к анонсу"
          className="mt-3 flex items-start gap-2.5 rounded-(--radius-inner) bg-fill px-3 py-2.5 text-subhead text-ink"
        >
          <IconAlert width={20} height={20} className="shrink-0 text-ink" />
          <div className="grid min-w-0 gap-1">
            <p className="m-0 font-semibold text-pretty">{WARNINGS_INTRO}</p>
            {warnings.map((w) => (
              <p key={w} className="m-0 text-ink-2">
                {w}
              </p>
            ))}
          </div>
        </div>
      )}
      {result && dups.length > 0 && (
        <List title={DUPS_TITLE}>
          {dups.map((d) => (
            <Row key={d.id} title={d.title} to={`/hackathons/${d.id}`} state={linkState} />
          ))}
        </List>
      )}
      {job && !form && (
        <ImportFill
          key={`fill-${job.id}`}
          draft={fill}
          onDone={() => {
            if (!fill) return
            setJob(null)
            setFill(null)
            openForm(fill, aiFilledKeys(fill))
          }}
        />
      )}
      {form?.aiFilled && (
        <p role="status" className="mt-3 mb-0 rounded-(--radius-inner) bg-ai-soft px-3 py-2.5 text-subhead text-ink-2 motion-safe:animate-pop">
          ИИ заполнил {filled} {plural(filled, ['поле', 'поля', 'полей'])} из {FILL_FIELDS.length}. Допиши пустые, остальное проверь.
        </p>
      )}
      {form && (
        <DraftForm
          key={form.key}
          formId={draftFormId}
          footerless
          initial={form.draft}
          aiFilled={form.aiFilled}
          onChange={changeDraft}
          onInvalid={setInvalid}
          onSubmit={(d) => submit.mutate(d)}
        />
      )}
      {/* свой key у низа каждого шага: кнопка под пальцем не переиспользуется как кнопка
          отправки следующего шага (в браузере действие по умолчанию идёт после перерисовки) */}
      {form ? (
        <SheetFooter key="form" error={archived ? null : invalid ? new Error(invalid) : submit.error}>
          {archived && (
            <InlineError error={submit.error}>
              <span>{archived.text}</span>{' '}
              <Link
                className="rounded-(--radius-inner) font-semibold text-ink"
                to={`/hackathons/${archived.id}`}
                state={linkState}
              >
                Открыть хак в архиве
              </Link>
            </InlineError>
          )}
          <Button type="submit" form={draftFormId} variant="primary" size="lg" block pending={submit.isPending}>
            Добавить в каталог
          </Button>
        </SheetFooter>
      ) : (
        <SheetFooter key="url">
          <Button type="submit" form={urlFormId} variant="primary" size="lg" block pending={start.isPending}>
            Загрузить
          </Button>
          <Button variant="tertiary" size="lg" block onClick={manual}>
            Заполнить вручную
          </Button>
        </SheetFooter>
      )}
    </>
  )
}
