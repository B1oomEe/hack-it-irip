import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { components } from '../api/schema'
import type { MotionStatus } from '../lib/motionLoader'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { hack } from './fixtures'

type Job = components['schemas']['ImportJobOut']
type Draft = components['schemas']['HackathonDraft']

// статус фич motion: по умолчанию «грузятся» (как в остальных тестах), один тест — «не загрузились»
const motion = vi.hoisted(() => ({ status: 'loading' as MotionStatus }))
vi.mock(import('../lib/motionLoader'), async (orig) => ({
  ...(await orig()),
  motionStatus: () => motion.status,
}))

const URL_ = 'https://example.com/hack'
const KEY = 'hk:propose-draft'
const ADMIN_TEXT = 'Без ссылки на регистрацию у организатора хак сначала посмотрит админ.'
const SENT_TEXT = 'Соберём досье — хак появится в Пуле и придёт всем в бот.'

const DRAFT: Draft = {
  title: 'Новый хак', organizer: 'Орг', description: 'Хак про ИИ-агентов', location: 'Москва', format: 'online',
  prize: '1 000 000 ₽', registration_url: 'https://example.com/reg', starts_on: '2026-12-01', ends_on: '2026-12-02',
  team_size: '', website: URL_, registration_closes_at: '2026-11-25', tags: [], links: [], banner_url: null,
  cases: [], stages: [{ title: 'Отбор', is_post_results: false, events: [] }],
}

const done = (over: Partial<Job> = {}): Job => ({
  status: 'done', step: null, steps_done: ['fetch', 'ai', 'check', 'dups'], draft: DRAFT, duplicates: [],
  registration_closed: false, warnings: [], error: '', ...over,
})

/** Без движения: шторка встаёт и уходит сразу, поля импорта появляются без анимации. */
function reduceMotion() {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
  }))
}

/** Пул с одним хаком, импорт сразу готов, отправка отдаёт хак с id 1. */
function mockApi(job: Job = done()) {
  mockMe()
  const sent: { draft: Draft; source_url: string }[] = []
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([hack])),
    http.get('*/api/hackathons/1', () =>
      HttpResponse.json({ ...hack, id: 1, title: 'Новый хак', cases: [], stages: [], submitted_by: 10 }),
    ),
    http.post('*/api/import-jobs', () => HttpResponse.json({ id: 5 })),
    http.get('*/api/import-jobs/:id', () => HttpResponse.json(job)),
    http.post('*/api/hackathons', async ({ request }) => {
      sent.push((await request.json()) as (typeof sent)[number])
      return HttpResponse.json({ ...hack, id: 1, title: 'Новый хак' })
    }),
  )
  return sent
}

async function openSheet(path = '/') {
  renderApp(path)
  if (path === '/') await userEvent.click(await screen.findByRole('link', { name: 'Предложить' }))
  return screen.findByRole('dialog', { name: 'Новый хак' })
}

/** Ручная форма по ссылке: ввести ссылку, «Заполнить вручную», вписать название и ссылку
 *  регистрации (без неё хак сначала смотрит админ). */
async function manualForm(dlg: HTMLElement, title = 'Ручной хак', reg = 'https://example.com/reg') {
  await userEvent.type(within(dlg).getByLabelText('Ссылка на анонс'), URL_)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Заполнить вручную' }))
  await userEvent.type(within(dlg).getByLabelText('Название'), title)
  if (reg) await userEvent.type(within(dlg).getByLabelText('Ссылка регистрации'), reg)
}

beforeEach(() => {
  motion.status = 'loading'
  reduceMotion()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('propose_opens_as_full_sheet_over_pool', async () => {
  mockApi()
  renderApp('/')
  const link = await screen.findByRole('link', { name: 'Предложить' })
  expect(link).toHaveAttribute('href', '/propose')
  await userEvent.click(link)
  const dlg = await screen.findByRole('dialog', { name: 'Новый хак' })
  expect(dlg).toHaveAttribute('data-sheet-size', 'full')
  expect(within(dlg).getByRole('heading', { name: 'Новый хак' })).toBeInTheDocument()
  expect(within(dlg).getByLabelText('Ссылка на анонс')).toHaveAttribute('placeholder', 'https://…')
  // кнопки шага «Ссылка» — в закреплённом низу шторки
  const footer = dlg.querySelector('[data-sheet-footer]') as HTMLElement
  expect(within(footer).getByRole('button', { name: 'Загрузить' })).toBeInTheDocument()
  expect(within(footer).getByRole('button', { name: 'Заполнить вручную' })).toBeInTheDocument()
  // лента под шторкой на месте, формы в ленте нет
  expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
  expect(screen.getByText('Хакатон Бета')).toBeInTheDocument()
})

test('propose_direct_url_shows_pool_under_sheet', async () => {
  mockApi()
  const dlg = await openSheet('/propose')
  expect(dlg).toHaveAttribute('data-sheet-size', 'full')
  expect(await screen.findByText('Хакатон Бета')).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
})

test('propose_cancel_closes_sheet', async () => {
  mockApi()
  const dlg = await openSheet()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
})

test('propose_cancel_after_direct_url_goes_to_pool', async () => {
  mockApi()
  const dlg = await openSheet('/propose')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Предложить' })).toBeInTheDocument()
})

test('propose_without_motion_renders_full_screen', async () => {
  motion.status = 'failed'
  mockApi()
  renderApp('/propose')
  expect(await screen.findByRole('heading', { level: 1, name: 'Новый хак' })).toBeInTheDocument()
  expect(screen.getByLabelText('Ссылка на анонс')).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('heading', { level: 1, name: 'Пул' })).toBeNull()
  // кнопки — внизу экрана над таббаром
  const footer = screen.getByRole('button', { name: 'Загрузить' }).closest('[data-screen-footer]')
  expect(footer).not.toBeNull()
})

test('propose_url_required_at_field', async () => {
  mockApi()
  const dlg = await openSheet()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Заполнить вручную' }))
  const input = within(dlg).getByLabelText('Ссылка на анонс')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  const msg = within(dlg).getByText('Сначала вставьте ссылку на анонс, по ней хак узнаётся в пуле.')
  expect(input.getAttribute('aria-describedby')).toContain(msg.id)
  expect(within(dlg).queryByLabelText('Название')).toBeNull()
})

test('propose_success_offers_more_and_open', async () => {
  const haptic = (await import('../lib/haptics')).haptic
  const success = vi.spyOn(haptic, 'success')
  const sent = mockApi()
  const dlg = await openSheet()
  await manualForm(dlg)
  // шаг «Форма»: отправка — в закреплённом низу
  const footer = dlg.querySelector('[data-sheet-footer]') as HTMLElement
  await userEvent.click(within(footer).getByRole('button', { name: 'Добавить в каталог' }))
  expect(await within(dlg).findByRole('heading', { name: 'Хак отправлен' })).toBeInTheDocument()
  expect(within(dlg).getByText(SENT_TEXT)).toBeInTheDocument()
  expect(within(dlg).queryByText(ADMIN_TEXT)).toBeNull()
  expect(sent[0].source_url).toBe(URL_)
  expect(sent[0].draft.title).toBe('Ручной хак')
  expect(success).toHaveBeenCalledTimes(1)
  expect(within(footer).getByRole('button', { name: 'Готово' })).toBeInTheDocument()
  expect(within(footer).getByRole('button', { name: 'Предложить ещё' })).toBeInTheDocument()
  // «Открыть хак» — третьей кнопкой закреплённого низа (спека §2), шторка нового хака поверх Пула
  await userEvent.click(within(footer).getByRole('button', { name: 'Открыть хак' }))
  const hackDlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  expect(await within(hackDlg).findByRole('heading', { name: 'Новый хак' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Новый хак' })).toBeNull()
  expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
  success.mockRestore()
})

test('propose_done_closes_sheet', async () => {
  mockApi()
  const dlg = await openSheet()
  await manualForm(dlg)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Добавить в каталог' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Готово' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toBeInTheDocument()
})

test('propose_more_resets_to_url_step', async () => {
  mockApi()
  const dlg = await openSheet()
  await manualForm(dlg)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Добавить в каталог' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Предложить ещё' }))
  expect(within(dlg).queryByRole('heading', { name: 'Хак отправлен' })).toBeNull()
  expect(within(dlg).getByLabelText('Ссылка на анонс')).toHaveValue('')
  expect(within(dlg).queryByLabelText('Название')).toBeNull()
  expect(within(dlg).getByRole('button', { name: 'Загрузить' })).toBeInTheDocument()
  expect(within(dlg).getByRole('button', { name: 'Заполнить вручную' })).toBeInTheDocument()
  expect(within(dlg).queryByText('Есть неотправленный черновик')).toBeNull()
})

test('propose_draft_restored', async () => {
  mockApi()
  const first = renderApp('/propose')
  const dlg = await screen.findByRole('dialog', { name: 'Новый хак' })
  await manualForm(dlg, 'Черновой хак')
  // сохраняется с дебаунсом 500 мс
  await waitFor(() => expect(localStorage.getItem(KEY)).toContain('Черновой хак'), { timeout: 2000 })
  first.unmount()

  renderApp('/propose')
  const again = await screen.findByRole('dialog', { name: 'Новый хак' })
  expect(within(again).getByText('Есть неотправленный черновик')).toBeInTheDocument()
  expect(within(again).queryByLabelText('Название')).toBeNull()
  await userEvent.click(within(again).getByRole('button', { name: 'Продолжить' }))
  expect(within(again).getByLabelText('Название')).toHaveValue('Черновой хак')
  expect(within(again).getByLabelText('Ссылка на анонс')).toHaveValue(URL_)
  expect(within(again).queryByText('Есть неотправленный черновик')).toBeNull()
})

test('propose_draft_start_over_clears', async () => {
  mockApi()
  localStorage.setItem(KEY, JSON.stringify({ url: URL_, draft: { ...DRAFT, title: 'Старый' } }))
  const dlg = await openSheet('/propose')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Начать заново' }))
  expect(within(dlg).queryByText('Есть неотправленный черновик')).toBeNull()
  expect(localStorage.getItem(KEY)).toBeNull()
  expect(within(dlg).getByLabelText('Ссылка на анонс')).toHaveValue('')
})

test('propose_draft_cleared_after_submit', async () => {
  mockApi()
  const first = renderApp('/propose')
  const dlg = await screen.findByRole('dialog', { name: 'Новый хак' })
  await manualForm(dlg)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Добавить в каталог' }))
  await within(dlg).findByRole('heading', { name: 'Хак отправлен' })
  // отложенное сохранение после отправки черновик не воскрешает
  await new Promise((r) => setTimeout(r, 700))
  expect(localStorage.getItem(KEY)).toBeNull()
  first.unmount()

  renderApp('/propose')
  const again = await screen.findByRole('dialog', { name: 'Новый хак' })
  expect(within(again).queryByText('Есть неотправленный черновик')).toBeNull()
})

test('propose_warnings_note_not_red', async () => {
  mockApi(done({ warnings: ['Это конференция или митап, а не хакатон'], registration_closed: true }))
  const dlg = await openSheet()
  await userEvent.type(within(dlg).getByLabelText('Ссылка на анонс'), URL_)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Загрузить' }))
  const note = await within(dlg).findByRole('note', { name: 'Замечания к анонсу' })
  expect(within(note).getByText('Это конференция или митап, а не хакатон')).toBeInTheDocument()
  expect(note).toHaveClass('bg-fill')
  expect(note.className).not.toMatch(/accent/)
  expect(note.querySelector('ul, li')).toBeNull()
  expect(note.querySelector('svg')).not.toBeNull()
  // по порядку: «регистрация закрыта» (тон дедлайна), потом замечания
  const closed = within(dlg).getByText('Регистрация, похоже, уже закрыта — хак сразу уйдёт в архив')
  expect(closed).toHaveClass('bg-accent-soft', 'text-accent-text')
  expect(closed.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('propose_success_without_reg_link_mentions_admin', async () => {
  mockApi(done({ warnings: ['Ссылка на регистрацию ведёт на агрегатор, а не к организатору'] }))
  const dlg = await openSheet()
  await userEvent.type(within(dlg).getByLabelText('Ссылка на анонс'), URL_)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Загрузить' }))
  await within(dlg).findByRole('note', { name: 'Замечания к анонсу' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Добавить в каталог' }))
  expect(await within(dlg).findByRole('heading', { name: 'Хак отправлен' })).toBeInTheDocument()
  expect(within(dlg).getByText(ADMIN_TEXT)).toBeInTheDocument()
  expect(within(dlg).queryByText(SENT_TEXT)).toBeNull()
})

test('propose_success_with_closed_registration_mentions_archive', async () => {
  mockApi(done({ registration_closed: true }))
  const dlg = await openSheet()
  await userEvent.type(within(dlg).getByLabelText('Ссылка на анонс'), URL_)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Загрузить' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Добавить в каталог' }))
  expect(await within(dlg).findByText('Регистрация уже закрыта — хак сразу уйдёт в архив.')).toBeInTheDocument()
  expect(within(dlg).queryByText(SENT_TEXT)).toBeNull()
})

test('propose_manual_without_reg_link_mentions_admin', async () => {
  mockApi()
  const dlg = await openSheet()
  await manualForm(dlg, 'Ручной хак', '')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Добавить в каталог' }))
  expect(await within(dlg).findByText(ADMIN_TEXT)).toBeInTheDocument()
})

test('propose_manual_click_does_not_submit_form', async () => {
  // кнопка низа шага «Ссылка» не должна стать кнопкой отправки формы посреди того же нажатия
  const sent = mockApi()
  const dlg = await openSheet()
  await userEvent.type(within(dlg).getByLabelText('Ссылка на анонс'), URL_)
  const manual = within(dlg).getByRole('button', { name: 'Заполнить вручную' })
  await userEvent.click(manual)
  expect(within(dlg).getByLabelText('Название')).toHaveValue('')
  // в браузере действие по умолчанию идёт после перерисовки: тот же узел, ставший «Добавить
  // в каталог» (type=submit), отправил бы пустую форму — узел должен быть новым
  expect(manual.isConnected).toBe(false)
  expect(within(dlg).queryByRole('alert')).toBeNull()
  expect(sent).toHaveLength(0)
})
