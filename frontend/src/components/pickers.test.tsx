import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { haptic, resetHapticsForTest } from '../lib/haptics'
import { renderUi } from '../test/utils'
import { DateField, DateTimeField, DateTimeSheet, SelectField, SelectSheet, Stepper, Textarea } from './pickers'
import type { Option } from './pickers'
import { FillBadge } from './ui'

beforeEach(() => resetHapticsForTest())
afterEach(() => vi.restoreAllMocks())

type Format = 'online' | 'offline' | 'hybrid'
const FORMATS: Option<Format>[] = [
  { value: 'online', label: 'онлайн' },
  { value: 'offline', label: 'офлайн' },
  { value: 'hybrid', label: 'гибрид' },
]

function FieldHost({
  initial = null,
  onChange = () => {},
  badge,
  error,
}: {
  initial?: Format | null
  onChange?: (v: Format) => void
  badge?: ReactNode
  error?: ReactNode
}) {
  const [v, setV] = useState<Format | null>(initial)
  return (
    <SelectField
      label="Формат"
      value={v}
      options={FORMATS}
      badge={badge}
      error={error}
      onChange={(x) => {
        onChange(x)
        setV(x)
      }}
    />
  )
}

test('select_field_opens_sheet_and_picks', async () => {
  const tick = vi.spyOn(haptic, 'tick')
  const onChange = vi.fn()
  renderUi(<FieldHost onChange={onChange} />)
  const field = screen.getByRole('button', { name: 'Формат' })
  expect(field).toHaveAttribute('aria-haspopup', 'dialog')
  expect(field).toHaveTextContent('не выбрано')
  await userEvent.click(field)
  const dlg = await screen.findByRole('dialog', { name: 'Формат' })
  expect(within(dlg).getByRole('heading', { name: 'Формат' })).toBeInTheDocument()
  await userEvent.click(within(dlg).getByRole('radio', { name: 'гибрид' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith('hybrid')
  expect(tick).toHaveBeenCalledOnce()
  // одиночный выбор закрывает шторку сам — с анимацией
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('button', { name: 'Формат' })).toHaveAccessibleDescription('гибрид')
})

test('select_sheet_shows_check_on_selected', async () => {
  renderUi(<SelectSheet open title="Формат" options={FORMATS} value="offline" onChange={() => {}} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog', { name: 'Формат' })
  const chosen = within(dlg).getByRole('radio', { name: 'офлайн' })
  expect(chosen).toHaveAttribute('aria-checked', 'true')
  expect(chosen.querySelector('[data-selected]')).not.toBeNull()
  for (const name of ['онлайн', 'гибрид']) {
    const r = within(dlg).getByRole('radio', { name })
    expect(r).toHaveAttribute('aria-checked', 'false')
    expect(r.querySelector('[data-selected]')).toBeNull()
  }
  // выбор — чернилами, не красным
  const mark = chosen.querySelector('[data-selected]') as Element
  expect(mark).toHaveClass('text-ink')
  expect(dlg.innerHTML).not.toMatch(/bg-action|text-accent/)
  // одиночный выбор: «Отмена» закрывает без выбора
  expect(within(dlg).getByRole('button', { name: 'Отмена' })).toBeInTheDocument()
})

const people = (n: number): Option<number>[] =>
  [
    'Аня Ёлкина',
    'Борис',
    'Вера',
    'Глеб',
    'Дина',
    'Егор',
    'Женя',
    'Зоя',
    'Игорь',
    'Кира',
  ]
    .slice(0, n)
    .map((label, i) => ({ value: i, label, description: i === 3 ? '@gleb' : undefined }))

test('select_sheet_search_over_eight', async () => {
  const { unmount } = renderUi(
    <SelectSheet open title="Ответственный" options={people(8)} value={null} onChange={() => {}} onClose={() => {}} />,
  )
  const small = await screen.findByRole('dialog', { name: 'Ответственный' })
  expect(within(small).queryByRole('searchbox')).toBeNull()
  unmount()

  renderUi(<SelectSheet open title="Ответственный" options={people(9)} value={null} onChange={() => {}} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog', { name: 'Ответственный' })
  const search = within(dlg).getByRole('searchbox', { name: 'Поиск' })
  // без учёта регистра и «ё/е»
  await userEvent.type(search, 'елк')
  expect(within(dlg).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Аня Ёлкина'])
  // по описанию тоже, «@» не обязателен
  await userEvent.clear(search)
  await userEvent.type(search, '@gleb')
  expect(within(dlg).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Глеб@gleb'])
  await userEvent.clear(search)
  await userEvent.type(search, 'щщщ')
  expect(within(dlg).queryAllByRole('radio')).toHaveLength(0)
  expect(within(dlg).getByText('Ничего не нашли')).toBeInTheDocument()
  expect(within(dlg).getByText('Попробуйте другое слово.')).toBeInTheDocument()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Сбросить поиск' }))
  expect(within(dlg).getAllByRole('radio')).toHaveLength(9)
})

const TEAMS: Option<number>[] = [
  { value: 1, label: 'Байтовые волки', disabled: true, reason: 'уже взяли' },
  { value: 2, label: 'Ночные кодеры' },
]

test('select_sheet_disabled_option_shows_reason', async () => {
  const tick = vi.spyOn(haptic, 'tick')
  const onChange = vi.fn()
  const onClose = vi.fn()
  renderUi(<SelectSheet open title="Какой команде?" options={TEAMS} value={null} onChange={onChange} onClose={onClose} />)
  const dlg = await screen.findByRole('dialog', { name: 'Какой команде?' })
  const taken = within(dlg).getByRole('radio', { name: /Байтовые волки/ })
  expect(taken).toHaveAttribute('aria-disabled', 'true')
  expect(taken).toHaveTextContent('уже взяли')
  expect(within(dlg).getByRole('radio', { name: 'Ночные кодеры' })).not.toHaveAttribute('aria-disabled')
  // без обработчика тап по недоступному ничего не делает и шторку не закрывает
  await userEvent.click(taken)
  await new Promise((r) => setTimeout(r, 400))
  expect(onChange).not.toHaveBeenCalled()
  expect(tick).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Какой команде?' })).toBeInTheDocument()
})

test('select_sheet_disabled_select_calls_handler', async () => {
  const onChange = vi.fn()
  const onDisabled = vi.fn()
  const onClose = vi.fn()
  renderUi(
    <SelectSheet
      open
      title="Какой команде?"
      options={TEAMS}
      value={null}
      onChange={onChange}
      onDisabledSelect={onDisabled}
      onClose={onClose}
    />,
  )
  const dlg = await screen.findByRole('dialog', { name: 'Какой команде?' })
  const taken = within(dlg).getByRole('radio', { name: /Байтовые волки/ })
  // ведёт дальше (открыть участие) — шеврон
  expect(taken.querySelector('[data-chevron]')).not.toBeNull()
  await userEvent.click(taken)
  expect(onDisabled).toHaveBeenCalledExactlyOnceWith(1)
  expect(onChange).not.toHaveBeenCalled()
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
})

const CASES: Option<string>[] = [
  { value: 'a', label: 'Кейс А', description: 'Сбер' },
  { value: 'b', label: 'Кейс Б' },
  { value: 'c', label: 'Кейс В' },
]

function MultiHost({ onChange, onClose = () => {} }: { onChange: (v: string[]) => void; onClose?: () => void }) {
  const [open, setOpen] = useState(true)
  return (
    <SelectSheet
      open={open}
      multiple
      title="Кейсы"
      options={CASES}
      value={['a']}
      doneLabel="Сохранить кейсы"
      onChange={onChange}
      onClose={() => {
        onClose()
        setOpen(false)
      }}
    />
  )
}

test('select_sheet_multiple_done', async () => {
  const tick = vi.spyOn(haptic, 'tick')
  const onChange = vi.fn()
  renderUi(<MultiHost onChange={onChange} />)
  const dlg = await screen.findByRole('dialog', { name: 'Кейсы' })
  expect(within(dlg).queryAllByRole('radio')).toHaveLength(0)
  const a = within(dlg).getByRole('checkbox', { name: /Кейс А/ })
  const b = within(dlg).getByRole('checkbox', { name: 'Кейс Б' })
  expect(a).toHaveAttribute('aria-checked', 'true')
  expect(b).toHaveAttribute('aria-checked', 'false')
  // галочка — слева, тот же круг чернилами
  expect(a.querySelector('[data-check] .bg-ink')).not.toBeNull()
  await userEvent.click(b)
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Кейс В' }))
  await userEvent.click(a)
  expect(tick).toHaveBeenCalledTimes(3)
  // до «Готово» наружу ничего не уходит, шторка открыта
  expect(onChange).not.toHaveBeenCalled()
  expect(b).toHaveAttribute('aria-checked', 'true')
  expect(a).toHaveAttribute('aria-checked', 'false')
  const footer = dlg.querySelector('[data-sheet-footer]') as HTMLElement
  const done = within(footer).getByRole('button', { name: 'Сохранить кейсы' })
  expect(done).toHaveClass('bg-action', 'min-h-13')
  await userEvent.click(done)
  // порядок — как в списке вариантов
  expect(onChange).toHaveBeenCalledExactlyOnceWith(['b', 'c'])
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('select_sheet_multiple_done_label_defaults', async () => {
  renderUi(<SelectSheet open multiple title="Кейсы" options={CASES} value={[]} onChange={() => {}} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog', { name: 'Кейсы' })
  expect(within(dlg).getByRole('button', { name: 'Готово' })).toBeInTheDocument()
})

test('select_field_has_no_native_select', async () => {
  const { container } = renderUi(<FieldHost initial="online" />)
  expect(container.querySelector('select, input[type="radio"], option')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Формат' }))
  await screen.findByRole('dialog', { name: 'Формат' })
  expect(document.querySelector('select, input[type="radio"], option')).toBeNull()
})

test('select_field_long_value_truncates_value_not_label', () => {
  renderUi(<FieldHost initial="hybrid" />)
  const field = screen.getByLabelText('Формат')
  // подпись не сжимается длинным значением («Ответственный» — «По умолчанию — капитан…»):
  // обрезается значение
  const [label, value] = [field.firstElementChild!, field.querySelector('[id$="-value"]')!]
  expect(label).toHaveClass('shrink-0')
  expect(value).toHaveClass('flex-1', 'truncate')
})

test('select_field_name_is_label_value_is_description', async () => {
  const { unmount } = renderUi(<FieldHost initial="hybrid" badge={<FillBadge ai />} />)
  // имя — ровно подпись (метка «✦ ИИ» в него не попадает), значение — описание
  const field = screen.getByLabelText('Формат')
  expect(field.tagName).toBe('BUTTON')
  expect(field).toHaveAccessibleName('Формат')
  expect(field).toHaveAccessibleDescription(/^гибрид/)
  expect(field).not.toHaveAttribute('aria-invalid')
  unmount()

  renderUi(<FieldHost error="Выберите формат" />)
  const empty = screen.getByLabelText('Формат')
  expect(empty).toHaveAccessibleDescription('не выбрано Выберите формат')
  expect(empty).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Выберите формат')).toHaveClass('text-accent-text')
})

// ——— дата и время, степпер, многострочное поле ———

function today() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
}

function DateSheetHost({
  value,
  withTime = 'optional',
  onDone,
  onClose = () => {},
}: {
  value: string | null
  withTime?: 'optional' | 'required' | 'never'
  onDone: (v: string | null) => void
  onClose?: () => void
}) {
  const [open, setOpen] = useState(true)
  return (
    <DateTimeSheet
      open={open}
      title="Регистрация до"
      value={value}
      withTime={withTime}
      onDone={onDone}
      onClose={() => {
        onClose()
        setOpen(false)
      }}
    />
  )
}

test('date_sheet_picks_day_and_time', async () => {
  today()
  const tick = vi.spyOn(haptic, 'tick')
  const onDone = vi.fn()
  const onClose = vi.fn()
  renderUi(<DateSheetHost value={null} onDone={onDone} onClose={onClose} />)
  const dlg = await screen.findByRole('dialog', { name: 'Регистрация до' })
  expect(within(dlg).getByRole('heading', { name: 'Регистрация до' })).toBeInTheDocument()
  expect(within(dlg).getByText('Ноябрь 2026')).toBeInTheDocument()
  const footer = dlg.querySelector('[data-sheet-footer]') as HTMLElement
  const done = within(footer).getByRole('button', { name: 'Готово' })
  // день не выбран — отдавать нечего
  expect(done).toBeDisabled()

  const day = within(dlg).getByRole('button', { name: '15 ноября' })
  await userEvent.click(day)
  expect(tick).toHaveBeenCalledOnce()
  expect(day).toHaveAttribute('aria-pressed', 'true')
  // выбранный — чернилами, не красным
  expect(day.innerHTML).toMatch(/bg-ink/)
  expect(dlg.innerHTML).not.toMatch(/bg-accent|text-accent/)

  // время выключено — полей нет; включили — 23:59 (так сервер понимает дату без времени)
  expect(within(dlg).queryByRole('textbox', { name: 'Часы' })).toBeNull()
  const sw = within(dlg).getByRole('switch', { name: 'Со временем' })
  expect(sw).toHaveAttribute('aria-checked', 'false')
  await userEvent.click(sw)
  const hh = within(dlg).getByRole('textbox', { name: 'Часы' })
  const mm = within(dlg).getByRole('textbox', { name: 'Минуты' })
  expect(hh).toHaveValue('23')
  expect(mm).toHaveValue('59')
  expect(hh).toHaveAttribute('inputmode', 'numeric')
  expect(hh).toHaveAttribute('maxlength', '2')
  expect(hh).toHaveAttribute('placeholder', 'ЧЧ')
  expect(mm).toHaveAttribute('placeholder', 'ММ')
  expect(within(dlg).getByText('Время московское')).toBeInTheDocument()

  await userEvent.clear(hh)
  await userEvent.type(hh, '9')
  await userEvent.clear(mm)
  await userEvent.type(mm, '3')
  await userEvent.click(done)
  expect(onDone).toHaveBeenCalledExactlyOnceWith('2026-11-15T09:03')
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  vi.useRealTimers()
})

test('date_sheet_preset_sets_time', async () => {
  today()
  const tick = vi.spyOn(haptic, 'tick')
  const onDone = vi.fn()
  renderUi(<DateSheetHost value="2026-11-15T10:00" onDone={onDone} />)
  const dlg = await screen.findByRole('dialog', { name: 'Регистрация до' })
  expect(within(dlg).getByRole('switch', { name: 'Со временем' })).toHaveAttribute('aria-checked', 'true')
  expect(within(dlg).getByRole('button', { name: '15 ноября' })).toHaveAttribute('aria-pressed', 'true')
  const presets = within(dlg).getByRole('group', { name: 'Быстрый выбор времени' })
  expect(within(presets).getAllByRole('button').map((b) => b.textContent)).toEqual(['10:00', '12:00', '18:00', '23:59'])
  expect(within(presets).getByRole('button', { name: '10:00' })).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(within(presets).getByRole('button', { name: '18:00' }))
  expect(tick).toHaveBeenCalledOnce()
  expect(within(presets).getByRole('button', { name: '18:00' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(presets).getByRole('button', { name: '10:00' })).toHaveAttribute('aria-pressed', 'false')
  expect(within(dlg).getByRole('textbox', { name: 'Часы' })).toHaveValue('18')
  expect(within(dlg).getByRole('textbox', { name: 'Минуты' })).toHaveValue('00')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Готово' }))
  expect(onDone).toHaveBeenCalledExactlyOnceWith('2026-11-15T18:00')
  vi.useRealTimers()
})

test('date_sheet_clear_returns_null', async () => {
  today()
  const onDone = vi.fn()
  const onClose = vi.fn()
  const { unmount } = renderUi(<DateSheetHost value="2026-11-15" onDone={onDone} onClose={onClose} />)
  let dlg = await screen.findByRole('dialog', { name: 'Регистрация до' })
  // дата без времени — переключатель выключен, времени нет
  expect(within(dlg).getByRole('switch', { name: 'Со временем' })).toHaveAttribute('aria-checked', 'false')
  const clear = within(dlg).getByRole('button', { name: 'Очистить' })
  expect(clear.className).not.toMatch(/bg-action/)
  await userEvent.click(clear)
  expect(onDone).toHaveBeenCalledExactlyOnceWith(null)
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  unmount()

  // время обязательно — ни «Очистить», ни переключателя, поля времени сразу
  const { unmount: unmount2 } = renderUi(<DateSheetHost value="2026-11-15" withTime="required" onDone={() => {}} />)
  dlg = await screen.findByRole('dialog', { name: 'Регистрация до' })
  expect(within(dlg).queryByRole('button', { name: 'Очистить' })).toBeNull()
  expect(within(dlg).queryByRole('switch')).toBeNull()
  expect(within(dlg).getByRole('textbox', { name: 'Часы' })).toHaveValue('23')
  unmount2()

  // только день — ни времени, ни пресетов
  renderUi(<DateSheetHost value="2026-11-15" withTime="never" onDone={() => {}} />)
  dlg = await screen.findByRole('dialog', { name: 'Регистрация до' })
  expect(within(dlg).queryByRole('switch')).toBeNull()
  expect(within(dlg).queryByRole('textbox')).toBeNull()
  expect(within(dlg).queryByText('Время московское')).toBeNull()
  expect(within(dlg).queryByRole('button', { name: '10:00' })).toBeNull()
  expect(within(dlg).getByRole('button', { name: 'Очистить' })).toBeInTheDocument()
  vi.useRealTimers()
})

test('date_sheet_day_buttons_named', async () => {
  today()
  const onDone = vi.fn()
  renderUi(<DateSheetHost value="2026-11-15" withTime="never" onDone={onDone} />)
  const dlg = await screen.findByRole('dialog', { name: 'Регистрация до' })
  const grid = within(dlg).getByRole('group', { name: 'Ноябрь 2026' })
  const days = within(grid).getAllByRole('button')
  // ноябрь 2026: с понедельника 26 октября по воскресенье 6 декабря
  expect(days).toHaveLength(42)
  expect(days[0]).toHaveAccessibleName('26 октября')
  expect(days[41]).toHaveAccessibleName('6 декабря')
  for (const d of days) expect(d.getAttribute('aria-label')).toMatch(/^\d{1,2} [а-я]+$/)
  // сегодня обведено, выбранный нажат
  const now = within(grid).getByRole('button', { name: '1 ноября' })
  expect(now).toHaveAttribute('aria-current', 'date')
  expect(within(grid).getAllByRole('button').filter((b) => b.hasAttribute('aria-current'))).toEqual([now])
  expect(within(grid).getByRole('button', { name: '15 ноября' })).toHaveAttribute('aria-pressed', 'true')
  expect(days.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1)

  // листание месяцев
  await userEvent.click(within(dlg).getByRole('button', { name: 'Следующий месяц' }))
  const dec = within(dlg).getByRole('group', { name: 'Декабрь 2026' })
  await userEvent.click(within(dec).getByRole('button', { name: '3 декабря' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Предыдущий месяц' }))
  expect(within(dlg).getByRole('group', { name: 'Ноябрь 2026' })).toBeInTheDocument()
  // день соседнего месяца в хвосте сетки выбирается и перелистывает на свой месяц
  await userEvent.click(within(dlg).getByRole('button', { name: '30 октября' }))
  expect(within(dlg).getByRole('group', { name: 'Октябрь 2026' })).toBeInTheDocument()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Готово' }))
  expect(onDone).toHaveBeenCalledExactlyOnceWith('2026-10-30')
  vi.useRealTimers()
})

function DateFieldHost({ initial, onChange = () => {}, time = false }: { initial: string; onChange?: (v: string) => void; time?: boolean }) {
  const [v, setV] = useState(initial)
  const change = (x: string) => {
    onChange(x)
    setV(x)
  }
  return time ? (
    <DateTimeField label="Регистрация до" value={v} onChange={change} />
  ) : (
    <DateField label="Начало" value={v} onChange={change} />
  )
}

test('date_field_shows_broken_value_hint', async () => {
  today()
  const onChange = vi.fn()
  const { unmount } = renderUi(<DateFieldHost initial="середина ноября" onChange={onChange} />)
  const field = screen.getByRole('button', { name: 'Начало' })
  expect(field).toHaveAttribute('aria-haspopup', 'dialog')
  expect(field).toHaveAttribute('aria-invalid', 'true')
  // строка от ИИ — как есть, и что с ней делать
  expect(field).toHaveTextContent('середина ноября')
  expect(field).toHaveAccessibleDescription('середина ноября Неверный формат — выберите дату заново')
  expect(screen.getByText('Неверный формат — выберите дату заново')).toHaveClass('text-accent-text')

  await userEvent.click(field)
  const dlg = await screen.findByRole('dialog', { name: 'Начало' })
  // только день: переключателя времени нет
  expect(within(dlg).queryByRole('switch')).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: '26 ноября' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Готово' }))
  expect(onChange).toHaveBeenCalledExactlyOnceWith('2026-11-26')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const fixed = screen.getByRole('button', { name: 'Начало' })
  expect(fixed).not.toHaveAttribute('aria-invalid')
  expect(fixed).toHaveAccessibleDescription('26 ноя')
  expect(screen.queryByText('Неверный формат — выберите дату заново')).toBeNull()
  unmount()

  // день и время: человеческий вид, «Очистить» → пустая строка, «не указано»
  const onDT = vi.fn()
  renderUi(<DateFieldHost time initial="2026-11-15T23:59" onChange={onDT} />)
  const dt = screen.getByRole('button', { name: 'Регистрация до' })
  expect(dt).toHaveAccessibleDescription('15 ноя, 23:59')
  await userEvent.click(dt)
  const dlg2 = await screen.findByRole('dialog', { name: 'Регистрация до' })
  expect(within(dlg2).getByRole('switch', { name: 'Со временем' })).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(within(dlg2).getByRole('button', { name: 'Очистить' }))
  expect(onDT).toHaveBeenCalledExactlyOnceWith('')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('button', { name: 'Регистрация до' })).toHaveAccessibleDescription('не указано')
  vi.useRealTimers()
})

function StepperHost({ initial = 1, onChange = () => {} }: { initial?: number; onChange?: (n: number) => void }) {
  const [v, setV] = useState(initial)
  return (
    <Stepper
      value={v}
      max={3}
      aria-label="Место"
      onChange={(n) => {
        onChange(n)
        setV(n)
      }}
    />
  )
}

test('stepper_clamps_min_max', async () => {
  const onChange = vi.fn()
  renderUi(<StepperHost onChange={onChange} />)
  const num = screen.getByRole('spinbutton', { name: 'Место' })
  const minus = screen.getByRole('button', { name: 'Уменьшить' })
  const plus = screen.getByRole('button', { name: 'Увеличить' })
  expect(num).toHaveValue('1')
  expect(num).toHaveAttribute('inputmode', 'numeric')
  expect(num).toHaveAttribute('aria-valuemin', '1')
  expect(num).toHaveAttribute('aria-valuemax', '3')
  expect(minus).toBeDisabled()
  await userEvent.click(plus)
  await userEvent.click(plus)
  expect(onChange.mock.calls.map((c) => c[0])).toEqual([2, 3])
  expect(num).toHaveValue('3')
  expect(num).toHaveAttribute('aria-valuenow', '3')
  expect(plus).toBeDisabled()
  expect(minus).toBeEnabled()

  await userEvent.click(minus)
  expect(num).toHaveValue('2')

  // ввод с клавиатуры тапом по числу — за границы не выходит
  onChange.mockClear()
  await userEvent.clear(num)
  await userEvent.type(num, '50')
  await userEvent.tab()
  expect(onChange).toHaveBeenLastCalledWith(3)
  expect(num).toHaveValue('3')
  await userEvent.clear(num)
  await userEvent.type(num, '0{Enter}')
  expect(onChange).toHaveBeenLastCalledWith(1)
  expect(num).toHaveValue('1')
  // пусто — остаётся прежнее
  onChange.mockClear()
  await userEvent.clear(num)
  await userEvent.tab()
  expect(onChange).not.toHaveBeenCalled()
  expect(num).toHaveValue('1')
  // буквы не печатаются
  await userEvent.clear(num)
  await userEvent.type(num, 'a2')
  expect(num).toHaveValue('2')
  await userEvent.tab()
  expect(onChange).toHaveBeenLastCalledWith(2)
})

function TextareaHost() {
  const [v, setV] = useState('')
  return <Textarea aria-label="Текст" value={v} onChange={setV} />
}

test('textarea_grows', async () => {
  const LINE = 24
  // у jsdom нет раскладки: высота содержимого — по числу строк, не меньше rows
  vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
    return Math.max(this.rows, this.value.split('\n').length) * LINE
  })
  renderUi(<TextareaHost />)
  const ta = screen.getByRole('textbox', { name: 'Текст' })
  expect(ta.tagName).toBe('TEXTAREA')
  expect(ta).toHaveAttribute('rows', '3')
  expect(ta.style.height).toBe(`${3 * LINE}px`)
  await userEvent.type(ta, 'раз{Enter}два{Enter}три{Enter}четыре{Enter}пять')
  expect(ta).toHaveValue('раз\nдва\nтри\nчетыре\nпять')
  expect(ta.style.height).toBe(`${5 * LINE}px`)
  await userEvent.clear(ta)
  expect(ta.style.height).toBe(`${3 * LINE}px`)
  // высота меняется сразу, без анимации; свой класс, не inputCls
  expect(ta.className).not.toMatch(/transition/)
  expect(ta.className).toMatch(/resize-none/)
})

test('pickers_render_no_native_date_inputs', async () => {
  today()
  const NATIVE = 'select, option, input[type="date"], input[type="datetime-local"], input[type="time"], input[type="number"], input[type="radio"]'
  const { container } = renderUi(
    <>
      <DateFieldHost initial="2026-11-15" />
      <DateFieldHost time initial="2026-11-15T10:00" />
      <StepperHost />
      <TextareaHost />
    </>,
  )
  expect(container.querySelector(NATIVE)).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Регистрация до' }))
  await screen.findByRole('dialog', { name: 'Регистрация до' })
  expect(document.querySelector(NATIVE)).toBeNull()
  vi.useRealTimers()
})
