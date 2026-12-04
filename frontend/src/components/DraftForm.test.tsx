import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderUi } from '../test/utils'
import DraftForm, { type Draft } from './DraftForm'

const initial: Draft = {
  title: 'Хак', organizer: 'Орг', description: '', format: 'online', location: '', website: '', registration_url: '',
  starts_on: '2026-11-01', ends_on: '2026-11-20', prize: '', team_size: '', tags: ['ai'], banner_url: null,
  links: [{ label: 'Регламент', url: 'https://x.ru/rules' }],
  cases: [{ id: 5, title: 'Кейс А' }],
  stages: [
    {
      id: 11, title: 'Отбор', is_post_results: false,
      events: [{ id: 21, title: 'Регистрация', kind: 'personal', due_at: '15 ноября' }],
    },
  ],
}

const NATIVE =
  'select, option, input[type="date"], input[type="datetime-local"], input[type="time"], input[type="number"], input[type="radio"]'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Открыть поле-строку с шторкой и вернуть шторку. */
async function openSheet(name: string, index = 0) {
  await userEvent.click(screen.getAllByRole('button', { name })[index])
  return screen.findByRole('dialog', { name })
}

async function closed() {
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0))
}

/** В шторке даты: день, «Со временем» и пресет времени, «Готово». */
async function pickDateTime(name: string, day: string, time?: string) {
  const dlg = await openSheet(name)
  await userEvent.click(within(dlg).getByRole('button', { name: day }))
  if (time) {
    const sw = within(dlg).getByRole('switch', { name: 'Со временем' })
    if (sw.getAttribute('aria-checked') !== 'true') await userEvent.click(sw)
    const presets = within(dlg).getByRole('group', { name: 'Быстрый выбор времени' })
    await userEvent.click(within(presets).getByRole('button', { name: time }))
  }
  await userEvent.click(within(dlg).getByRole('button', { name: 'Готово' }))
  // закрылась именно эта шторка: под ней может остаться шторка ивента
  await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())
}

/** Открыть шторку ивента строкой (или «＋ Ивент») и вернуть её. */
async function openEvent(row: string | RegExp, title = 'Ивент') {
  await userEvent.click(screen.getByRole('button', { name: row }))
  return screen.findByRole('dialog', { name: title })
}

/** Тип ивента в его шторке: вариант по названию. */
async function pickKind(label: string) {
  const sheet = await openSheet('Тип')
  await userEvent.click(within(sheet).getByRole('radio', { name: new RegExp(`^${label}`) }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Тип' })).toBeNull())
}

test('full_editor_keeps_ids_and_edits_nested', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={initial} submitLabel="Сохранить" onSubmit={onSubmit} />)

  // неразборчивая дата ИИ видна на строке ивента и блокирует отправку с понятным текстом
  const broken = screen.getByRole('button', { name: /^Ивент Регистрация/ })
  expect(broken).toHaveAttribute('aria-invalid', 'true')
  expect(broken).toHaveTextContent('15 ноября')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Некорректная дата ивента «Регистрация»')
  expect(onSubmit).not.toHaveBeenCalled()

  // чиним: в шторке ивента выбираем день и время дедлайна
  const sheet = await openEvent(/^Ивент Регистрация/)
  expect(within(sheet).getByRole('button', { name: 'Дедлайн' })).toHaveAttribute('aria-invalid', 'true')
  await pickDateTime('Дедлайн', '10 ноября', '18:00')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Готово' }))
  await closed()
  const fixed = screen.getByRole('button', { name: /^Ивент Регистрация/ })
  expect(fixed).not.toHaveAttribute('aria-invalid')
  expect(fixed).toHaveTextContent('до 10 ноя, 18:00')

  // новый ивент командного типа
  const fresh = await openEvent('Добавить ивент в этап Отбор', 'Новый ивент')
  await userEvent.type(within(fresh).getByLabelText('Название'), 'Загрузить решение')
  await pickKind('Командное')
  await userEvent.click(within(fresh).getByRole('button', { name: 'Готово' }))
  await closed()

  // этап «после итогов», кейс, ссылка, формат
  await userEvent.click(screen.getByRole('button', { name: 'Добавить этап' }))
  await userEvent.type(screen.getAllByLabelText('Название этапа')[1], 'После итогов')
  const post = screen.getAllByRole('switch', { name: 'После итогов' })[1]
  await userEvent.click(post)
  expect(post).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(screen.getByRole('button', { name: 'Удалить ссылку 1' }))
  const format = await openSheet('Формат')
  await userEvent.click(within(format).getByRole('radio', { name: 'гибрид' }))
  await closed()

  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect(onSubmit).toHaveBeenCalledTimes(1)
  const d = onSubmit.mock.calls[0][0] as Draft
  expect(d.format).toBe('hybrid')
  expect(d.links).toEqual([])
  expect(d.cases).toEqual([{ id: 5, title: 'Кейс А' }])
  expect(d.stages?.[0].id).toBe(11)
  expect(d.stages?.[0].is_post_results).toBe(false)
  expect(d.stages?.[0].events).toEqual([
    { id: 21, title: 'Регистрация', kind: 'personal', due_at: '2026-11-10T18:00' },
    { title: 'Загрузить решение', kind: 'team' },
  ])
  expect(d.stages?.[1]).toEqual({ title: 'После итогов', is_post_results: true, events: [] })
})

test('draft_form_edits_registration_until', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={{ ...initial, stages: [], registration_closes_at: '2026-11-10' }} submitLabel="Сохранить" onSubmit={onSubmit} />)
  expect(screen.getByRole('button', { name: 'Регистрация до' })).toHaveAccessibleDescription('10 ноя')
  await pickDateTime('Регистрация до', '10 ноября', '18:00')
  expect(screen.getByRole('button', { name: 'Регистрация до' })).toHaveAccessibleDescription('10 ноя, 18:00')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[0][0] as Draft).registration_closes_at).toBe('2026-11-10T18:00')

  const dlg = await openSheet('Регистрация до')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Очистить' }))
  await closed()
  expect(screen.getByRole('button', { name: 'Регистрация до' })).toHaveAccessibleDescription('не указано')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[1][0] as Draft).registration_closes_at).toBeNull()
})

test('draft_form_marks_ai_filled_and_manual_fields', () => {
  renderUi(
    <DraftForm
      initial={{ ...initial, stages: [] }}
      aiFilled={new Set<keyof Draft>(['title', 'organizer', 'starts_on', 'ends_on', 'format', 'cases'])}
      submitLabel="Сохранить"
      onSubmit={() => {}}
    />,
  )
  const field = (label: string) => screen.getByLabelText(label).closest('[data-field]') as HTMLElement
  // имя поля не меняется от метки: «Название», а не «Название заполнено ИИ»
  expect(within(field('Название')).getByText('заполнено ИИ')).toHaveClass('sr-only')
  expect(within(field('Название')).getByText('✦ ИИ')).toHaveAttribute('aria-hidden', 'true')
  expect(within(field('Размер команды')).getByText('вручную')).toBeInTheDocument()
  expect(screen.getByLabelText('Размер команды')).toHaveAttribute('placeholder', 'не нашёл, заполни')
  // у полей-пикеров метка тоже рядом, а имя — ровно подпись
  expect(within(field('Формат')).getByText('заполнено ИИ')).toBeInTheDocument()
  expect(within(field('Начало')).getByText('заполнено ИИ')).toBeInTheDocument()
  expect(within(field('Регистрация до')).getByText('вручную')).toBeInTheDocument()
  // поля вне FILL_FIELDS — без метки
  expect(within(field('Сайт')).queryByText('вручную')).toBeNull()
  expect(within(field('Сайт')).queryByText('заполнено ИИ')).toBeNull()
})

test('draft_form_without_ai_filled_has_no_badges', () => {
  renderUi(<DraftForm initial={initial} submitLabel="Сохранить" onSubmit={() => {}} />)
  expect(screen.queryByText('вручную')).toBeNull()
  expect(screen.queryByText('заполнено ИИ')).toBeNull()
})

test('draft_form_format_via_select_sheet', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={{ ...initial, stages: [] }} submitLabel="Сохранить" onSubmit={onSubmit} />)
  const field = screen.getByRole('button', { name: 'Формат' })
  expect(field).toHaveAttribute('aria-haspopup', 'dialog')
  expect(field).toHaveAccessibleDescription('онлайн')

  const dlg = await openSheet('Формат')
  const options = within(dlg).getAllByRole('radio')
  expect(options.map((o) => o.textContent)).toEqual(['не указан', 'онлайн', 'офлайн', 'гибрид'])
  expect(within(dlg).getByRole('radio', { name: 'онлайн' })).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(within(dlg).getByRole('radio', { name: 'офлайн' }))
  await closed()
  expect(screen.getByRole('button', { name: 'Формат' })).toHaveAccessibleDescription('офлайн')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[0][0] as Draft).format).toBe('offline')

  // «не указан» — снова null, как у прежнего пустого варианта
  const again = await openSheet('Формат')
  await userEvent.click(within(again).getByRole('radio', { name: 'не указан' }))
  await closed()
  expect(screen.getByRole('button', { name: 'Формат' })).toHaveAccessibleDescription('не указан')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[1][0] as Draft).format).toBeNull()
})

test('draft_form_dates_via_date_sheet', async () => {
  const onSubmit = vi.fn()
  renderUi(
    <DraftForm
      initial={{ ...initial, stages: [], starts_on: '', registration_closes_at: '' }}
      submitLabel="Сохранить"
      onSubmit={onSubmit}
    />,
  )
  expect(screen.getByRole('button', { name: 'Начало' })).toHaveAccessibleDescription('не указано')
  expect(screen.getByRole('button', { name: 'Конец' })).toHaveAccessibleDescription('20 ноя')

  // начало и конец — только день, без переключателя времени
  const start = await openSheet('Начало')
  expect(within(start).queryByRole('switch')).toBeNull()
  await userEvent.click(within(start).getByRole('button', { name: '5 ноября' }))
  await userEvent.click(within(start).getByRole('button', { name: 'Готово' }))
  await closed()
  expect(screen.getByRole('button', { name: 'Начало' })).toHaveAccessibleDescription('5 ноя')

  await pickDateTime('Конец', '22 ноября')
  // регистрация — день и, по желанию, время
  await pickDateTime('Регистрация до', '3 ноября', '12:00')
  expect(screen.getByRole('button', { name: 'Регистрация до' })).toHaveAccessibleDescription('3 ноя, 12:00')

  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  const d = onSubmit.mock.calls[0][0] as Draft
  expect(d.starts_on).toBe('2026-11-05')
  expect(d.ends_on).toBe('2026-11-22')
  expect(d.registration_closes_at).toBe('2026-11-03T12:00')
})

test('draft_form_description_is_textarea', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={{ ...initial, stages: [] }} submitLabel="Сохранить" onSubmit={onSubmit} />)
  const desc = screen.getByLabelText('Описание')
  expect(desc.tagName).toBe('TEXTAREA')
  await userEvent.type(desc, 'Первая строка{enter}Вторая')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[0][0] as Draft).description).toBe('Первая строка\nВторая')
})

test('draft_form_groups_have_titles', () => {
  renderUi(<DraftForm initial={{ ...initial, stages: [] }} submitLabel="Сохранить" onSubmit={() => {}} />)
  const group = (name: string) => screen.getByRole('group', { name })
  const has = (name: string, labels: string[]) => {
    for (const l of labels) expect(within(group(name)).getByLabelText(l)).toBeInTheDocument()
  }
  has('Основное', ['Название', 'Организатор', 'Описание'])
  has('Когда и где', ['Формат', 'Место', 'Начало', 'Конец', 'Регистрация до'])
  has('Ссылки', ['Сайт', 'Ссылка регистрации'])
  has('Призы и команда', ['Призовой фонд', 'Размер команды'])
  has('Теги', ['Теги'])
  has('Баннер', ['Баннер'])
  // порядок групп — как в спеке
  const titles = screen.getAllByRole('group').map((g) => g.querySelector('legend')?.textContent)
  expect(titles.slice(0, 6)).toEqual(['Основное', 'Когда и где', 'Ссылки', 'Призы и команда', 'Теги', 'Баннер'])
  // теги — по-прежнему строкой через запятую, с подсказкой
  expect(screen.getByLabelText('Теги')).toHaveValue('ai')
  expect(within(group('Теги')).getByText('Через запятую')).toBeInTheDocument()
  // адреса — с плейсхолдером
  for (const l of ['Сайт', 'Ссылка регистрации', 'Баннер']) {
    expect(screen.getByLabelText(l)).toHaveAttribute('placeholder', 'https://')
  }
})

test('draft_form_no_native_controls', async () => {
  const { container } = renderUi(<DraftForm initial={initial} submitLabel="Сохранить" onSubmit={() => {}} />)
  expect(container.querySelector(NATIVE)).toBeNull()
  await openSheet('Формат')
  expect(document.querySelector(NATIVE)).toBeNull()
  await userEvent.keyboard('{Escape}')
  await closed()
  await openSheet('Регистрация до')
  expect(document.querySelector(NATIVE)).toBeNull()
})

test('draft_form_invalid_scrolls_to_first_invalid_field', async () => {
  const scroll = vi.fn()
  const had = Object.prototype.hasOwnProperty.call(Element.prototype, 'scrollIntoView')
  Element.prototype.scrollIntoView = scroll
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={{ ...initial, title: '', stages: [] }} submitLabel="Сохранить" onSubmit={onSubmit} />)
  const title = screen.getByLabelText('Название')
  expect(title).not.toHaveAttribute('aria-invalid')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect(onSubmit).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('Укажите название хакатона')
  // ошибка у поля, и форма прокручивается к нему
  expect(title).toHaveAttribute('aria-invalid', 'true')
  expect(title).toHaveAccessibleDescription('Укажите название хакатона')
  await waitFor(() => expect(scroll).toHaveBeenCalled())
  expect(scroll.mock.contexts[0]).toBe(title)
  expect(title).toHaveFocus()

  await userEvent.type(title, 'Хак')
  expect(title).not.toHaveAttribute('aria-invalid')
  // в jsdom метода нет — заглушку убираем
  if (!had) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

test('stage_event_opens_event_sheet', async () => {
  const onSubmit = vi.fn()
  const ev = { id: 21, title: 'Регистрация', kind: 'personal' as const, due_at: '2026-11-15', action_url: 'https://x.ru/reg' }
  renderUi(
    <DraftForm
      initial={{ ...initial, stages: [{ id: 11, title: 'Отбор', is_post_results: false, events: [ev] }] }}
      submitLabel="Сохранить"
      onSubmit={onSubmit}
    />,
  )
  const stage = screen.getByRole('group', { name: 'Этап Отбор' })
  // ивент — строка с шевроном: название и «до …», полей ивента в форме нет
  const row = within(stage).getByRole('button', { name: 'Ивент Регистрация: до 15 ноя' })
  expect(row).toHaveTextContent('Регистрация')
  expect(row).toHaveTextContent('до 15 ноя')
  expect(row.querySelector('[data-chevron]')).not.toBeNull()
  expect(screen.queryByLabelText('Название ивента')).toBeNull()

  // шторка ивента: все поля, «Удалить ивент» и закреплённая «Готово»
  const sheet = await openEvent('Ивент Регистрация: до 15 ноя')
  expect(sheet.closest('[data-sheet-size]') ?? sheet).toHaveAttribute('data-sheet-size', 'auto')
  expect(within(sheet).getByLabelText('Название')).toHaveValue('Регистрация')
  expect(within(sheet).getByRole('button', { name: 'Тип' })).toHaveAccessibleDescription('Личное')
  expect(within(sheet).getByRole('button', { name: 'Доступно с' })).toHaveAccessibleDescription('не указано')
  expect(within(sheet).getByRole('button', { name: 'Дедлайн' })).toHaveAccessibleDescription('15 ноя')
  expect(within(sheet).getByLabelText('Ссылка на действие')).toHaveValue('https://x.ru/reg')
  expect(within(sheet).getByLabelText('Ссылка на действие')).toHaveAttribute('placeholder', 'https://')
  expect(within(sheet).getByRole('button', { name: 'Удалить ивент Регистрация' })).toBeInTheDocument()

  // правка уходит в форму только по «Готово»
  const title = within(sheet).getByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Регистрация на сайте')
  await pickDateTime('Доступно с', '5 ноября')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Готово' }))
  await closed()
  expect(within(stage).getByRole('button', { name: 'Ивент Регистрация на сайте: до 15 ноя' })).toBeInTheDocument()

  // «Удалить ивент» — сразу, без подтверждения: форма ещё не отправлена
  const again = await openEvent('Ивент Регистрация на сайте: до 15 ноя')
  await userEvent.click(within(again).getByRole('button', { name: 'Удалить ивент Регистрация на сайте' }))
  await closed()
  expect(within(stage).queryByRole('button', { name: /^Ивент / })).toBeNull()

  // новый ивент: без «Удалить», «Отмена» без правок ничего не добавляет
  const fresh = await openEvent('Добавить ивент в этап Отбор', 'Новый ивент')
  expect(within(fresh).queryByRole('button', { name: /^Удалить ивент/ })).toBeNull()
  await userEvent.click(within(fresh).getByRole('button', { name: 'Отмена' }))
  await closed()
  expect(within(stage).queryByRole('button', { name: /^Ивент / })).toBeNull()

  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[0][0] as Draft).stages?.[0].events).toEqual([])
})

test('event_sheet_edit_then_cancel_asks_and_discards', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={initial} submitLabel="Сохранить" onSubmit={onSubmit} />)
  const sheet = await openEvent(/^Ивент Регистрация/)
  await userEvent.type(within(sheet).getByLabelText('Название'), ' на сайте')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Отмена' }))
  const ask = await screen.findByRole('alertdialog', { name: 'Не сохранять изменения?' })
  await userEvent.click(within(ask).getByRole('button', { name: 'Не сохранять' }))
  await closed()
  expect(screen.getByRole('button', { name: /^Ивент Регистрация:/ })).toBeInTheDocument()
})

test('event_sheet_requires_title', async () => {
  renderUi(<DraftForm initial={initial} submitLabel="Сохранить" onSubmit={() => {}} />)
  const fresh = await openEvent('Добавить ивент в этап Отбор', 'Новый ивент')
  await userEvent.click(within(fresh).getByRole('button', { name: 'Готово' }))
  const title = within(fresh).getByLabelText('Название')
  expect(title).toHaveAttribute('aria-invalid', 'true')
  expect(title).toHaveAccessibleDescription('Укажите название ивента')
  expect(screen.getByRole('dialog', { name: 'Новый ивент' })).toBeInTheDocument()
})

test('event_sheet_kind_with_descriptions', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={initial} submitLabel="Сохранить" onSubmit={onSubmit} />)
  const fresh = await openEvent('Добавить ивент в этап Отбор', 'Новый ивент')
  expect(within(fresh).getByRole('button', { name: 'Тип' })).toHaveAccessibleDescription('Личное')
  await userEvent.type(within(fresh).getByLabelText('Название'), 'Финал')

  const kind = await openSheet('Тип')
  const options = within(kind).getAllByRole('radio')
  expect(options.map((o) => o.textContent)).toEqual([
    'ЛичноеГалочка у каждого из состава',
    'КомандноеОдна галочка у ответственного',
    'ВехаПросто дата, без галочек',
  ])
  await userEvent.click(within(kind).getByRole('radio', { name: /^Веха/ }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Тип' })).toBeNull())
  expect(within(fresh).getByRole('button', { name: 'Тип' })).toHaveAccessibleDescription('Веха')
  await userEvent.click(within(fresh).getByRole('button', { name: 'Готово' }))
  await closed()

  // строка нового ивента показывает «без срока», пока нет дедлайна
  expect(screen.getByRole('button', { name: 'Ивент Финал: без срока' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /^Ивент Регистрация/ }))
  const reg = await screen.findByRole('dialog', { name: 'Ивент' })
  await userEvent.click(within(reg).getByRole('button', { name: 'Удалить ивент Регистрация' }))
  await closed()
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[0][0] as Draft).stages?.[0].events).toEqual([{ title: 'Финал', kind: 'milestone' }])
})

test('add_link_row_adds_pair', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={{ ...initial, stages: [] }} submitLabel="Сохранить" onSubmit={onSubmit} />)
  const links = screen.getByRole('group', { name: 'Ссылки' })
  expect(within(links).getByLabelText('Название ссылки 1')).toHaveValue('Регламент')
  expect(within(links).getByLabelText('Адрес ссылки 1')).toHaveValue('https://x.ru/rules')

  // «＋ Ссылка» — строка-действие в той же группе: плюс и текст, без шеврона
  const add = within(links).getByRole('button', { name: 'Добавить ссылку' })
  expect(add).toHaveTextContent('Ссылка')
  expect(add.querySelector('[data-plus]')).not.toBeNull()
  expect(add.querySelector('[data-chevron]')).toBeNull()
  await userEvent.click(add)
  const label = within(links).getByLabelText('Название ссылки 2')
  const url = within(links).getByLabelText('Адрес ссылки 2')
  expect(url).toHaveAttribute('placeholder', 'https://')
  expect(within(links).getByRole('button', { name: 'Удалить ссылку 2' })).toBeInTheDocument()

  // без адреса не уходит: ошибка у поля адреса
  await userEvent.type(label, 'Чат')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect(onSubmit).not.toHaveBeenCalled()
  expect(url).toHaveAttribute('aria-invalid', 'true')
  await userEvent.type(url, 'https://t.me/chat')
  expect(url).not.toHaveAttribute('aria-invalid')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[0][0] as Draft).links).toEqual([
    { label: 'Регламент', url: 'https://x.ru/rules' },
    { label: 'Чат', url: 'https://t.me/chat' },
  ])
})

test('remove_case_keeps_others', async () => {
  const onSubmit = vi.fn()
  renderUi(
    <DraftForm
      initial={{ ...initial, stages: [], cases: [{ id: 5, title: 'Кейс А' }, { id: 6, title: 'Кейс Б', track: 'Финтех' }] }}
      submitLabel="Сохранить"
      onSubmit={onSubmit}
    />,
  )
  // кейс — своя группа: поля и «Удалить кейс» внизу неё
  const caseB = screen.getByRole('group', { name: 'Кейс Кейс Б' })
  expect(within(caseB).getByLabelText('Название кейса')).toHaveValue('Кейс Б')
  expect(within(caseB).getByLabelText('Трек')).toHaveValue('Финтех')
  expect(within(caseB).getByRole('button', { name: 'Удалить кейс Кейс Б' })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Удалить кейс Кейс А' }))
  expect(screen.getAllByLabelText('Название кейса')).toHaveLength(1)
  expect(screen.getByLabelText('Название кейса')).toHaveValue('Кейс Б')

  await userEvent.click(screen.getByRole('button', { name: 'Добавить кейс' }))
  expect(screen.getAllByLabelText('Название кейса')).toHaveLength(2)
  await userEvent.type(screen.getAllByLabelText('Название кейса')[1], 'Кейс В')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect((onSubmit.mock.calls[0][0] as Draft).cases).toEqual([
    { id: 6, title: 'Кейс Б', track: 'Финтех' },
    { title: 'Кейс В' },
  ])
})

test('draft_form_sections_cases_and_stages', () => {
  renderUi(<DraftForm initial={initial} aiFilled={new Set<keyof Draft>(['cases', 'stages'])} submitLabel="Сохранить" onSubmit={() => {}} />)
  // раздел подписан один раз сверху, с меткой «✦ ИИ»; группы кейсов и этапов — без своей подписи
  const titles = screen.getAllByRole('group').map((g) => g.querySelector(':scope > legend')?.textContent ?? '')
  expect(titles.filter((t) => t.startsWith('Кейсы'))).toEqual(['Кейсы ✦ ИИзаполнено ИИ'])
  expect(titles.filter((t) => t.startsWith('Этапы'))).toEqual(['Этапы ✦ ИИзаполнено ИИ'])
  expect(screen.getByRole('group', { name: 'Этап Отбор' }).querySelector(':scope > legend')).toBeNull()
  expect(screen.getByRole('button', { name: 'Добавить этап' })).toHaveTextContent('Этап')
  expect(screen.getByRole('button', { name: 'Удалить этап Отбор' })).toBeInTheDocument()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

test('draft_form_tags_typed_with_commas', async () => {
  const onSubmit = vi.fn()
  renderUi(<DraftForm initial={{ ...initial, stages: [] }} submitLabel="Сохранить" onSubmit={onSubmit} />)
  const tags = screen.getByLabelText('Теги')
  await userEvent.clear(tags)
  // запятая и пробел не съедаются на лету: второй тег набирается с клавиатуры
  await userEvent.type(tags, 'ИИ, финтех')
  expect(tags).toHaveValue('ИИ, финтех')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ tags: ['ИИ', 'финтех'] }))
})

test('draft_form_error_clears_when_fixed', async () => {
  const onInvalid = vi.fn()
  renderUi(<DraftForm initial={{ ...initial, title: '', stages: [] }} footerless onInvalid={onInvalid} onSubmit={() => {}} formId="f" />)
  const form = document.getElementById('f') as HTMLFormElement
  form.requestSubmit()
  await waitFor(() => expect(onInvalid).toHaveBeenLastCalledWith('Укажите название хакатона'))
  // исправили поле — ошибка у кнопки отправки не висит до следующего нажатия
  await userEvent.type(screen.getByLabelText('Название'), 'Хак')
  await waitFor(() => expect(onInvalid).toHaveBeenLastCalledWith(null))
})

test('draft_form_own_error_clears_when_fixed', async () => {
  renderUi(<DraftForm initial={{ ...initial, title: '', stages: [] }} submitLabel="Сохранить" onSubmit={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Укажите название хакатона')
  await userEvent.type(screen.getByLabelText('Название'), 'Хак')
  expect(screen.queryByRole('alert')).toBeNull()
})
