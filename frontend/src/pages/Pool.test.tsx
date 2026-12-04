import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { components } from '../api/schema'
import { haptic } from '../lib/haptics'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { hack } from './fixtures'

type Job = components['schemas']['ImportJobOut']
type Draft = components['schemas']['HackathonDraft']

const URL_ = 'https://example.com/hack'

const DRAFT: Draft = {
  title: 'Новый хак', organizer: 'Орг', description: 'Хак про ИИ-агентов', location: 'Москва', format: 'online',
  prize: '1 000 000 ₽', registration_url: 'https://example.com/reg', starts_on: '2026-12-01', ends_on: '2026-12-02',
  team_size: '', website: URL_, registration_closes_at: '2026-11-25', tags: [], links: [], banner_url: null,
  cases: [{ title: 'Кейс А' }], stages: [{ title: 'Отбор', is_post_results: false, events: [] }],
}

const running = (over: Partial<Job> = {}): Job => ({
  status: 'running', step: 'fetch', steps_done: [], draft: null, duplicates: [], registration_closed: false,
  warnings: [], error: '', ...over,
})
const done = (over: Partial<Job> = {}): Job => ({
  status: 'done', step: null, steps_done: ['fetch', 'ai', 'check', 'dups'], draft: DRAFT, duplicates: [],
  registration_closed: false, warnings: [], error: '', ...over,
})

/** Задача импорта: POST отдаёт id по очереди (5, 6, …), GET — текущее `state[id]` (тест меняет его сам). */
function mockImport(initial: Job) {
  const state: Record<number, Job> = {}
  const polls: Record<number, number> = {}
  let next = 5
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.post('*/api/import-jobs', () => {
      const id = next++
      state[id] = initial
      return HttpResponse.json({ id })
    }),
    http.get('*/api/import-jobs/:id', ({ params }) => {
      const id = Number(params.id)
      polls[id] = (polls[id] ?? 0) + 1
      return HttpResponse.json(state[id])
    }),
  )
  return { state, polls }
}

function reduceMotion() {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
  }))
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** Анимация — цепочка «таймер → рендер → эффект → таймер»: эффекты применяются на выходе из act,
 *  поэтому время двигаем короткими шагами. */
async function play(ms: number, step = 50) {
  for (let t = 0; t < ms; t += step) await advance(step)
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

/** «Предложить» в шапке Пула → шторка `/propose`. */
async function openPropose(u: ReturnType<typeof user>) {
  renderApp('/')
  await u.click(await screen.findByRole('link', { name: 'Предложить' }))
  await screen.findByRole('dialog', { name: 'Новый хак' })
}

async function startImport(u = user()) {
  mockMe()
  await openPropose(u)
  expect(screen.getByText(/заполнит поля, отмеченные значком/)).toHaveTextContent(
    '✦ ИИ заполнит поля, отмеченные значком. Остальное — вручную.',
  )
  await u.type(screen.getByLabelText('Ссылка на анонс'), URL_)
  await u.click(screen.getByRole('button', { name: 'Загрузить' }))
  return u
}

test('import_shows_steps_then_fills_form', async () => {
  const tick = vi.spyOn(haptic, 'tick')
  const { state } = mockImport(running({ step: 'ai', steps_done: ['fetch'] }))
  await startImport()
  const now = await screen.findByText('ИИ читает анонс')
  expect(now.closest('li')).toHaveAttribute('aria-current', 'step')
  expect(screen.getByText('Открываю страницу').closest('li')).toHaveAttribute('data-state', 'done')
  expect(screen.getByText('Ищу похожие в каталоге').closest('li')).toHaveAttribute('data-state', 'pending')
  // заготовка: метки ИИ у полей, формы ещё нет
  expect(screen.getByText('Призовой фонд')).toBeInTheDocument()
  expect(screen.queryByLabelText('Название')).toBeNull()

  state[5] = done()
  await advance(800)
  expect(screen.getByText('Ищу похожие в каталоге').closest('li')).toHaveAttribute('data-state', 'done')
  // поля заполняются по очереди: сразу формы нет
  expect(screen.queryByLabelText('Название')).toBeNull()
  await play(10_000)
  expect(screen.getByLabelText('Название')).toHaveValue('Новый хак')
  // дата — поле-строка со шторкой: значение по-человечески в описании
  expect(screen.getByRole('button', { name: 'Регистрация до' })).toHaveAccessibleDescription(/^25 ноя/)
  // тик на каждое поле
  expect(tick.mock.calls.length).toBeGreaterThanOrEqual(11)
})

test('import_marks_missing_fields_for_manual', async () => {
  const { state } = mockImport(running())
  await startImport()
  await screen.findByText('Открываю страницу')
  state[5] = done()
  let seen = false
  for (let i = 0; i < 150 && !seen; i++) {
    await advance(100)
    seen = screen.queryByText('не нашёл, заполни') !== null
  }
  expect(seen).toBe(true)
  await play(10_000)
  const field = screen.getByLabelText('Размер команды').closest('[data-field]') as HTMLElement
  expect(within(field).getByText('вручную')).toBeInTheDocument()
  expect(screen.getByLabelText('Размер команды')).toHaveAttribute('placeholder', 'не нашёл, заполни')
})

test('import_reduced_motion_fills_instantly', async () => {
  reduceMotion()
  const tick = vi.spyOn(haptic, 'tick')
  mockImport(done())
  await startImport()
  expect(await screen.findByLabelText('Название')).toHaveValue('Новый хак')
  expect(tick.mock.calls.length).toBeLessThanOrEqual(1)
})

test('import_summary_counts_filled', async () => {
  reduceMotion()
  mockImport(done())
  await startImport()
  expect(await screen.findByText('ИИ заполнил 10 полей из 11. Допиши пустые, остальное проверь.')).toBeInTheDocument()
  const title = screen.getByLabelText('Название').closest('[data-field]') as HTMLElement
  expect(within(title).getByText('заполнено ИИ')).toBeInTheDocument()
})

test('import_warns_when_registration_closed', async () => {
  reduceMotion()
  let body: { draft: Draft; source_url: string } | undefined
  mockImport(done({ registration_closed: true }))
  server.use(
    http.post('*/api/hackathons', async ({ request }) => {
      body = (await request.json()) as typeof body
      return HttpResponse.json({ id: 1 })
    }),
  )
  const u = await startImport()
  expect(await screen.findByText('Регистрация, похоже, уже закрыта — хак сразу уйдёт в архив')).toBeInTheDocument()
  await u.click(screen.getByRole('button', { name: 'Добавить в каталог' }))
  expect(await screen.findByText('Регистрация уже закрыта — хак сразу уйдёт в архив.')).toBeInTheDocument()
  expect(body?.source_url).toBe(URL_)
  expect(body?.draft.registration_closes_at).toBe('2026-11-25')
})

test('import_shows_warnings', async () => {
  reduceMotion()
  mockImport(
    done({
      warnings: [
        'Это конференция или митап, а не хакатон',
        'Ссылка на регистрацию ведёт на агрегатор, а не к организатору',
      ],
    }),
  )
  await startImport()
  const note = await screen.findByRole('note', { name: 'Замечания к анонсу' })
  expect(within(note).getByText('Это конференция или митап, а не хакатон')).toBeInTheDocument()
  expect(within(note).getByText('Ссылка на регистрацию ведёт на агрегатор, а не к организатору')).toBeInTheDocument()
  // черновик всё равно открыт для правки
  expect(screen.getByLabelText('Название')).toHaveValue('Новый хак')
})

test('import_without_warnings_has_no_note', async () => {
  reduceMotion()
  mockImport(done())
  await startImport()
  await screen.findByText('ИИ заполнил 10 полей из 11. Допиши пустые, остальное проверь.')
  expect(screen.queryByRole('note', { name: 'Замечания к анонсу' })).toBeNull()
})

test('import_timeout_falls_back_to_manual', async () => {
  const { polls } = mockImport(running({ step: 'ai', steps_done: ['fetch'] }))
  await startImport()
  await screen.findByText('ИИ читает анонс')
  await advance(60_000)
  expect(screen.queryByRole('alert')).toBeNull()
  await advance(31_000)
  expect(screen.getByRole('alert')).toHaveTextContent('Не удалось разобрать ссылку — заполните вручную')
  expect(screen.getByLabelText('Название')).toHaveValue('')
  expect(screen.getByLabelText('Сайт')).toHaveValue(URL_)
  // опрос остановлен
  const n = polls[5]
  await advance(3_000)
  expect(polls[5]).toBe(n)
})

test('import_shows_duplicates', async () => {
  reduceMotion()
  mockImport(done({ duplicates: [{ id: 42, title: 'Похожий хак' }] }))
  await startImport()
  const link = await screen.findByRole('link', { name: 'Похожий хак' })
  expect(link).toHaveAttribute('href', '/hackathons/42')
  expect(screen.getByRole('list', { name: 'Похоже, уже есть в пуле' })).toBeInTheDocument()
  expect(screen.getByLabelText('Название')).toHaveValue('Новый хак')
})

test('import_archived_url_shows_link', async () => {
  reduceMotion()
  mockImport(done())
  server.use(
    http.post('*/api/hackathons', () =>
      HttpResponse.json({ detail: 'Этот хакатон уже есть в архиве: /hackathons/77' }, { status: 409 }),
    ),
  )
  const u = await startImport()
  await u.click(await screen.findByRole('button', { name: 'Добавить в каталог' }))
  expect(await screen.findByText('Этот хакатон уже есть в архиве')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Открыть хак в архиве' })).toHaveAttribute('href', '/hackathons/77')
})

test('manual_during_import_stops_polling', async () => {
  const { state, polls } = mockImport(running())
  const u = await startImport()
  await screen.findByText('Открываю страницу')
  await u.click(screen.getByRole('button', { name: 'Заполнить вручную' }))
  await u.type(screen.getByLabelText('Название'), 'Ручной')
  const n = polls[5]
  // ответ старой задачи не должен перезаписать форму
  state[5] = done()
  await advance(3_000)
  expect(polls[5]).toBe(n)
  expect(screen.getByLabelText('Название')).toHaveValue('Ручной')
  expect(screen.queryByText('Открываю страницу')).toBeNull()

  // новый «Загрузить» — новая задача, старую больше не спрашиваем
  await u.click(screen.getByRole('button', { name: 'Загрузить' }))
  await advance(2_000)
  expect(polls[5]).toBe(n)
  expect(polls[6]).toBeGreaterThan(0)
})

test('import_render_step_only_when_reported', async () => {
  const { state } = mockImport(running({ step: 'fetch' }))
  await startImport()
  await screen.findByText('Открываю страницу')
  expect(screen.queryByText('Страница грузится скриптами — открываю в браузере')).toBeNull()
  state[5] = running({ step: 'render', steps_done: ['fetch'] })
  await advance(800)
  const render = screen.getByText('Страница грузится скриптами — открываю в браузере')
  expect(render.closest('li')).toHaveAttribute('aria-current', 'step')
})

test('import_error_shows_server_detail', async () => {
  mockImport(running({ status: 'failed', step: 'fetch', error: 'Страница не открылась: 404' }))
  await startImport()
  // текст сбоя — дословно как у таймаута (Global Constraints), причина с сервера — рядом
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось разобрать ссылку — заполните вручную')
  expect(screen.getByText('Страница не открылась: 404')).toBeInTheDocument()
  expect(screen.getByLabelText('Название')).toHaveValue('')
  expect(screen.getByLabelText('Сайт')).toHaveValue(URL_)
})

test('import_generic_failure_shows_exact_text', async () => {
  mockImport(running({ status: 'failed', step: 'ai', error: 'Не удалось разобрать ссылку' }))
  await startImport()
  expect(await screen.findByRole('alert')).toHaveTextContent(/^Не удалось разобрать ссылку — заполните вручную$/)
  // общий серверный текст не дублируется строкой ниже
  expect(screen.queryByText('Не удалось разобрать ссылку')).toBeNull()
  expect(screen.queryByText('Заполните форму ниже вручную.')).toBeNull()
  expect(screen.getByLabelText('Сайт')).toHaveValue(URL_)
})

test('import_start_error_opens_empty_form', async () => {
  mockMe()
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.post('*/api/import-jobs', () =>
      HttpResponse.json({ detail: 'Прошлая ссылка ещё разбирается — подождите минуту' }, { status: 409 }),
    ),
  )
  const u = user()
  await openPropose(u)
  await u.type(screen.getByLabelText('Ссылка на анонс'), URL_)
  await u.click(screen.getByRole('button', { name: 'Загрузить' }))
  expect(await screen.findByText('Прошлая ссылка ещё разбирается — подождите минуту')).toBeInTheDocument()
  expect(screen.getByLabelText('Название')).toHaveValue('')
})

test('manual_form_requires_link_and_submits_source_url', async () => {
  mockMe()
  let body: { draft: { title: string; stages: { title: string }[] }; source_url: string } | undefined
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.post('*/api/hackathons', async ({ request }) => {
      body = (await request.json()) as typeof body
      return HttpResponse.json({ id: 1 })
    }),
  )
  const u = user()
  await openPropose(u)
  await u.click(screen.getByRole('button', { name: 'Заполнить вручную' }))
  expect(screen.getByText(/Сначала вставьте ссылку на анонс/)).toBeInTheDocument()
  expect(screen.queryByLabelText('Название')).toBeNull()

  await u.type(screen.getByLabelText('Ссылка на анонс'), 'https://example.com/manual')
  await u.click(screen.getByRole('button', { name: 'Заполнить вручную' }))
  // ручная форма — без меток ИИ
  expect(screen.queryByText('вручную')).toBeNull()
  await u.type(screen.getByLabelText('Название'), 'Ручной хак')
  await u.click(screen.getByRole('button', { name: 'Добавить в каталог' }))
  await screen.findByRole('heading', { name: 'Хак отправлен' })
  expect(body?.source_url).toBe('https://example.com/manual')
  expect(body?.draft.title).toBe('Ручной хак')
  expect(body?.draft.stages.map((s) => s.title)).toEqual(['Основной этап'])
})

describe('registration_chips', () => {
  const card = (over: Record<string, unknown>) => ({ ...hack, registration_deadline: null, registration_source: null, ...over })

  test('pool_card_shows_closing_soon_chip', async () => {
    mockMe()
    server.use(
      http.get('*/api/hackathons', () =>
        HttpResponse.json([card({ registration_deadline: '2026-11-03T20:59:00Z', registration_source: 'event' })]),
      ),
    )
    renderApp('/')
    const chip = await screen.findByText('закрывается скоро')
    expect(chip.closest('a')).toHaveTextContent('Хакатон Бета')
  })

  test('pool_card_shows_no_dates_chip', async () => {
    mockMe()
    server.use(
      http.get('*/api/hackathons', () =>
        HttpResponse.json([
          card({ starts_on: null, ends_on: null }),
          card({ id: 6, title: 'Далёкий', registration_deadline: '2026-12-10T20:59:00Z', registration_source: 'hack' }),
        ]),
      ),
    )
    renderApp('/')
    expect(await screen.findByText('сроки не указаны')).toBeInTheDocument()
    expect(screen.getByText('до 10 дек')).toBeInTheDocument()
  })

  test('pool_archive_tab_lists_archived', async () => {
    mockMe()
    const asked: (string | null)[] = []
    server.use(
      http.get('*/api/hackathons', ({ request }) => {
        const status = new URL(request.url).searchParams.get('status')
        asked.push(status)
        return HttpResponse.json(
          status === 'archived'
            ? [card({ id: 8, status: 'archived', title: 'Старый хак', registration_deadline: '2026-10-01T20:59:00Z' })]
            : [card({})],
        )
      }),
    )
    const u = user()
    renderApp('/')
    await screen.findByText('Хакатон Бета')
    expect(screen.getByRole('button', { name: 'Лента' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('button', { name: 'Календарь' })).toBeNull()
    await u.click(screen.getByRole('button', { name: 'Архив' }))
    const old = await screen.findByText('Старый хак')
    expect(asked).toContain('archived')
    expect(screen.getByRole('button', { name: 'Архив' })).toHaveAttribute('aria-pressed', 'true')
    expect(old.closest('a')).toHaveTextContent('в архиве')
    expect(old.closest('a')).toHaveAttribute('href', '/hackathons/8')
    expect(screen.queryByText('Хакатон Бета')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Предложить' })).toBeNull()

    await u.click(screen.getByRole('button', { name: 'Лента' }))
    expect(await screen.findByText('Хакатон Бета')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Предложить' })).toBeInTheDocument()
  })

  test('archived_hack_shows_archive_chip_without_take', async () => {
    mockMe()
    server.use(
      http.get('*/api/hackathons/5', () =>
        HttpResponse.json({
          ...card({ status: 'archived', registration_deadline: '2026-10-20T20:59:00Z', registration_source: 'hack' }),
          registration_closes_at: '2026-10-20', cases: [], stages: [], submitted_by: 1,
        }),
      ),
    )
    renderApp('/hackathons/5')
    await screen.findByRole('heading', { name: 'Хакатон Бета' })
    expect(screen.getByText('в архиве')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Взять в команду' })).toBeNull()
  })

  test('pool_hack_screen_shows_registration_chip', async () => {
    mockMe()
    server.use(
      http.get('*/api/hackathons/5', () =>
        HttpResponse.json({
          ...card({ registration_deadline: '2026-11-20T20:59:00Z', registration_source: 'event' }),
          registration_closes_at: null, cases: [], stages: [], submitted_by: 1,
        }),
      ),
    )
    renderApp('/hackathons/5')
    expect(await screen.findByText('регистрация до 20 ноя')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Взять в команду' })).toBeInTheDocument()
  })
})

describe('pool_screen', () => {
  const card = (over: Record<string, unknown>) => ({ ...hack, registration_deadline: null, registration_source: null, ...over })
  const feed = (list: unknown[]) => server.use(http.get('*/api/hackathons', () => HttpResponse.json(list)))
  /** n хаков: у каждого своё название и организатор, у пятого — тег. */
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      card({
        id: 100 + i,
        title: `Хак номер ${i + 1}`,
        organizer: i === 2 ? 'Ёлка Лабс' : `Организатор ${i + 1}`,
        tags: i === 4 ? ['финтех'] : [],
      }),
    )

  test('pool_title_and_propose_button', async () => {
    mockMe()
    feed([card({})])
    const u = user()
    renderApp('/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Пул хакатонов' })).toBeNull()
    // «Предложить» — ссылка на шторку `/propose`, а не раскрывашка формы над лентой
    const propose = screen.getByRole('link', { name: 'Предложить' })
    expect(propose).toHaveAttribute('href', '/propose')
    // сегмент — во всю ширину
    expect(screen.getByRole('group', { name: 'Вид' })).toHaveClass('w-full')
    await screen.findByText('Хакатон Бета')
    await u.click(propose)
    const dlg = await screen.findByRole('dialog', { name: 'Новый хак' })
    expect(within(dlg).getByLabelText('Ссылка на анонс')).toBeInTheDocument()
  })

  test('pool_card_is_single_link', async () => {
    mockMe()
    feed([card({ organizer: 'ИТМО и Napoleon IT', registration_deadline: '2026-12-10T20:59:00Z', registration_source: 'hack' })])
    renderApp('/')
    const title = await screen.findByText('Хакатон Бета')
    const item = title.closest('li') as HTMLElement
    const links = within(item).getAllByRole('link')
    expect(links).toHaveLength(1)
    const [link] = links
    expect(link).toHaveAttribute('href', '/hackathons/5')
    expect(title).toHaveClass('text-headline', 'line-clamp-2')
    const org = within(link).getByText('ИТМО и Napoleon IT')
    expect(org).toHaveClass('text-subhead', 'truncate')
    // ряд меты: чип «до …», даты и формат — всё внутри одной ссылки
    expect(within(link).getByText('до 10 дек')).toBeInTheDocument()
    expect(within(link).getByText('1 ноя – 2 ноя')).toBeInTheDocument()
    expect(within(link).getByText('онлайн')).toBeInTheDocument()
    expect(link.querySelectorAll('svg')).toHaveLength(2)
    // элемент сетки может сжаться: многоточие у организатора, а не карточка шире экрана
    expect(item).toHaveClass('min-w-0')
  })

  const TEAMS = [
    { id: 1, is_captain: true, name: 'Байтовые волки', color: 2 },
    { id: 2, is_captain: false, name: 'Команда Б', color: 3 },
    { id: 3, is_captain: true, name: 'Команда В', color: 4 },
    { id: 4, is_captain: false, name: 'Команда Г', color: 5 },
  ]
  const mp = (team_id: number, status: string) => ({ participation_id: 70 + team_id, team_id, status })
  /** Чипы-пилюли карточки по тексту: регистрация, затем команды. */
  const pills = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>('[class*="radius-pill"]'))
  const pill = (el: HTMLElement, text: string) => pills(el).find((c) => c.textContent === text)

  test('pool_card_shows_my_team_chip', async () => {
    mockMe({ teams: TEAMS })
    feed([
      card({ my_participations: [mp(1, 'participating'), mp(9, 'considering')] }),
      card({ id: 6, title: 'Свободный' }),
    ])
    renderApp('/')
    const link = (await screen.findByText('Хакатон Бета')).closest('a') as HTMLElement
    const chip = pill(link, 'Байтовые волки: участвуем')!
    expect(chip).toHaveClass('bg-fill', 'text-ink-2')
    expect(within(chip).getByText('участвуем')).toBeInTheDocument()
    expect(chip.querySelector('[data-dot]')).toHaveStyle({ background: 'var(--color-team-2)' })
    // команды не из /me (имени нет) не рисуются, «+N» не появляется
    expect(pills(link).map((c) => c.textContent)).toEqual(['сроки не указаны', 'Байтовые волки: участвуем'])
    const free = screen.getByText('Свободный').closest('a') as HTMLElement
    expect(pills(free)).toHaveLength(1)
  })

  test('pool_card_chips_collapse_to_plus_n', async () => {
    mockMe({ teams: TEAMS })
    feed([card({ my_participations: [mp(1, 'participating'), mp(2, 'considering'), mp(3, 'proposed'), mp(4, 'declined')] })])
    renderApp('/')
    const link = (await screen.findByText('Хакатон Бета')).closest('a') as HTMLElement
    expect(pills(link).slice(1).map((c) => c.textContent)).toEqual([
      'Байтовые волки: участвуем',
      'Команда Б: рассматриваем',
      '+2',
    ])
  })

  test('pool_soon_chip_is_deadline_tone', async () => {
    mockMe()
    feed([
      card({ registration_deadline: '2026-11-03T20:59:00Z', registration_source: 'event' }),
      card({ id: 6, title: 'Далёкий', registration_deadline: '2026-12-10T20:59:00Z', registration_source: 'hack' }),
    ])
    renderApp('/')
    const soon = await screen.findByText('закрывается скоро')
    expect(soon).toHaveClass('bg-accent-soft', 'text-accent-text')
    expect(soon).not.toHaveClass('bg-accent')
    const far = screen.getByText('до 10 дек')
    expect(far).toHaveClass('bg-fill', 'text-ink-2')
  })

  test('pool_empty_feed_offers_propose', async () => {
    mockMe()
    feed([])
    const u = user()
    renderApp('/')
    expect(await screen.findByRole('heading', { name: 'В пуле пока пусто' })).toBeInTheDocument()
    expect(
      screen.getByText('Новых хакатонов нет. Нашли интересный — предложите его по ссылке на анонс.'),
    ).toBeInTheDocument()
    await u.click(screen.getByRole('link', { name: 'Предложить хак' }))
    const dlg = await screen.findByRole('dialog', { name: 'Новый хак' })
    expect(within(dlg).getByLabelText('Ссылка на анонс')).toBeInTheDocument()
  })

  test('pool_archive_explains', async () => {
    mockMe()
    let archived: unknown[] = [card({ id: 8, status: 'archived', title: 'Старый хак' })]
    server.use(
      http.get('*/api/hackathons', ({ request }) =>
        HttpResponse.json(new URL(request.url).searchParams.get('status') === 'archived' ? archived : [card({})]),
      ),
    )
    const u = user()
    const { unmount } = renderApp('/')
    await screen.findByText('Хакатон Бета')
    const note = 'Регистрация на эти хаки закрыта. Если команда уже взяла хак, он остаётся у неё в «Делах».'
    expect(screen.queryByText(note)).toBeNull()
    await u.click(screen.getByRole('button', { name: 'Архив' }))
    const old = await screen.findByText('Старый хак')
    expect(screen.getByText(note)).toBeInTheDocument()
    expect(old).toHaveClass('text-ink-2')
    expect(screen.queryByRole('link', { name: 'Предложить' })).toBeNull()
    unmount()

    archived = []
    renderApp('/')
    await screen.findByText('Хакатон Бета')
    await u.click(screen.getByRole('button', { name: 'Архив' }))
    expect(await screen.findByRole('heading', { name: 'В архиве пусто' })).toBeInTheDocument()
    expect(screen.getByText('Сюда попадают хаки, у которых закрылась регистрация.')).toBeInTheDocument()
    expect(screen.queryByText(note)).toBeNull()
    expect(screen.queryByRole('link', { name: /Предложить/ })).toBeNull()
  })

  test('pool_search_filters_and_resets', async () => {
    mockMe()
    feed(many(9))
    const u = user()
    renderApp('/')
    await screen.findByText('Хак номер 1')
    const search = screen.getByRole('searchbox', { name: 'Поиск' })
    // по организатору, без учёта «ё»
    await u.type(search, 'елка')
    expect(screen.getByText('Хак номер 3')).toBeInTheDocument()
    expect(screen.queryByText('Хак номер 1')).toBeNull()
    // по тегу
    await u.clear(search)
    await u.type(search, 'ФИНТЕХ')
    expect(screen.getByText('Хак номер 5')).toBeInTheDocument()
    expect(screen.queryByText('Хак номер 3')).toBeNull()
    // по названию
    await u.clear(search)
    await u.type(search, 'номер 9')
    expect(screen.getByText('Хак номер 9')).toBeInTheDocument()
    expect(screen.queryByText('Хак номер 1')).toBeNull()

    await u.clear(search)
    await u.type(search, 'квантовый')
    expect(screen.getByRole('heading', { name: 'Ничего не нашли' })).toBeInTheDocument()
    expect(screen.getByText('Попробуйте другое слово.')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Сбросить поиск' }))
    expect(search).toHaveValue('')
    expect(screen.getAllByText(/^Хак номер \d$/)).toHaveLength(9)
  })

  test('pool_search_hidden_for_short_list', async () => {
    mockMe()
    feed(many(8))
    renderApp('/')
    await screen.findByText('Хак номер 1')
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  test('pool_error_has_retry', async () => {
    mockMe()
    let fail = true
    server.use(
      http.get('*/api/hackathons', () =>
        fail ? HttpResponse.json({ detail: 'Internal Server Error' }, { status: 500 }) : HttpResponse.json([card({})]),
      ),
    )
    const u = user()
    renderApp('/')
    expect(await screen.findByRole('heading', { name: 'Не удалось загрузить пул' })).toBeInTheDocument()
    expect(screen.getByText('Сервер не ответил. Попробуйте ещё раз через минуту.')).toBeInTheDocument()
    expect(screen.queryByText('Internal Server Error')).toBeNull()
    // заголовок вкладки остаётся
    expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
    fail = false
    await u.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('Хакатон Бета')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Не удалось загрузить пул' })).toBeNull()
  })

  test('pool_loading_shows_skeleton', async () => {
    mockMe()
    server.use(http.get('*/api/hackathons', () => new Promise(() => {})))
    renderApp('/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
    expect(document.querySelectorAll('[data-skeleton-card]')).toHaveLength(3)
    expect(screen.getByText('Загрузка…')).toBeInTheDocument()
  })
})

test('pool_keeps_feed_when_background_refetch_fails', async () => {
  const { focusManager } = await import('@tanstack/react-query')
  mockMe()
  let fail = false
  server.use(
    http.get('*/api/hackathons', () =>
      fail ? HttpResponse.json({ detail: 'boom' }, { status: 500 }) : HttpResponse.json([{ ...hack, id: 1, title: 'Хак Альфа' }]),
    ),
  )
  renderApp('/')
  expect(await screen.findByText('Хак Альфа')).toBeInTheDocument()
  fail = true
  // вернулись в мини-апп — фоновый перезапрос упал: лента не сменяется экраном ошибки
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await new Promise((r) => setTimeout(r, 50))
  })
  expect(screen.getByText('Хак Альфа')).toBeInTheDocument()
  expect(screen.queryByText('Не удалось загрузить пул')).toBeNull()
  focusManager.setFocused(undefined)
})
