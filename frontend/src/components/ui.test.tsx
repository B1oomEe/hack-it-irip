import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LazyMotion, useReducedMotion } from 'motion/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import motionFeatures from '../lib/motionFeatures'
import {
  BackLink,
  Button,
  Check,
  Chip,
  DetailTitle,
  Field,
  HAPTIC_PRESS_DELAY_MS,
  IconButton,
  Overline,
  PressA,
  PressLink,
  ScreenTitle,
  Section,
  Segmented,
  SheetTitle,
  Switch,
  inputCls,
} from './ui'

vi.mock('../lib/haptics', () => ({ haptic: { tap: vi.fn(), tick: vi.fn() } }))
import { haptic } from '../lib/haptics'

// признак Telegram — isTMA() из SDK (lib/telegram.isInTelegram); остальное SDK — настоящее
const { isTMA } = vi.hoisted(() => ({ isTMA: vi.fn(() => false) }))
vi.mock('@telegram-apps/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@telegram-apps/sdk-react')>()),
  isTMA,
}))

// ползунок сегмента — единственный m.span в ui.tsx: зонд пишет его layoutId и transition в DOM,
// useReducedMotion — шпион поверх настоящего (по умолчанию ведёт себя как в приложении)
vi.mock('motion/react', async (importOriginal) => {
  const a = await importOriginal<typeof import('motion/react')>()
  const { createElement } = await import('react')
  function ThumbProbe({ layoutId, transition, ...rest }: Record<string, unknown>) {
    return createElement('span', { ...rest, 'data-layout-id': layoutId, 'data-transition': JSON.stringify(transition ?? null) })
  }
  return {
    ...a,
    useReducedMotion: vi.fn(a.useReducedMotion),
    m: new Proxy(a.m, { get: (t, k) => (k === 'span' ? ThumbProbe : Reflect.get(t, k)) }),
  }
})

test('button_taps_haptic_then_calls_onClick', async () => {
  const onClick = vi.fn()
  render(<Button onClick={onClick}>Ок</Button>)
  await userEvent.click(screen.getByRole('button', { name: 'Ок' }))
  expect(haptic.tap).toHaveBeenCalledOnce()
  expect(onClick).toHaveBeenCalledOnce()
})

test('check_is_a_real_checkbox_with_label', async () => {
  const onChange = vi.fn()
  render(<Check checked={false} onChange={onChange} aria-label="Отметить: Х" />)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Отметить: Х' }))
  expect(onChange).toHaveBeenCalledOnce()
})

test('press_link_taps_haptic_once_on_click', async () => {
  vi.mocked(haptic.tap).mockClear()
  render(pressableLink)
  await userEvent.click(screen.getByText('Карта'))
  // onTap у motion срабатывает после кадра
  await waitFor(() => expect(haptic.tap).toHaveBeenCalledOnce())
})

// жесты motion живут в features: в приложении они грузятся лениво, в тесте даём синхронно.
// Хаптика нажатия (usePressHaptic) — на ссылке с пружиной: нажимаемой карточки больше нет.
const pressableLink = (
  <MemoryRouter>
    <LazyMotion features={motionFeatures} strict>
      <PressLink to="/x">Карта</PressLink>
    </LazyMotion>
  </MemoryRouter>
)

const settle = () => new Promise((r) => setTimeout(r, 100))

test('press_link_no_haptic_on_cancelled_press', async () => {
  vi.mocked(haptic.tap).mockClear()
  render(pressableLink)
  const el = screen.getByText('Карта')
  const user = userEvent.setup()
  await user.pointer({ keys: '[MouseLeft>]', target: el })
  fireEvent.pointerCancel(el)
  await user.pointer({ keys: '[/MouseLeft]', target: el })
  await settle()
  expect(haptic.tap).not.toHaveBeenCalled()
  // контроль: без отмены тот же жест засчитывается
  await user.pointer([{ keys: '[MouseLeft>]', target: el }, { keys: '[/MouseLeft]', target: el }])
  await waitFor(() => expect(haptic.tap).toHaveBeenCalledOnce())
})

test('press_link_no_haptic_after_drag', async () => {
  vi.mocked(haptic.tap).mockClear()
  render(pressableLink)
  const el = screen.getByText('Карта')
  const user = userEvent.setup()
  await user.pointer([
    { keys: '[MouseLeft>]', target: el, coords: { clientX: 0, clientY: 0, pageX: 0, pageY: 0 } },
    { target: el, coords: { clientX: 0, clientY: 40, pageX: 0, pageY: 40 } },
    { keys: '[/MouseLeft]', target: el },
  ])
  await settle()
  expect(haptic.tap).not.toHaveBeenCalled()
  // контроль: тап без движения
  await user.pointer([{ keys: '[MouseLeft>]', target: el }, { keys: '[/MouseLeft]', target: el }])
  await waitFor(() => expect(haptic.tap).toHaveBeenCalledOnce())
})

test('press_link_renders_link_and_taps_haptic', async () => {
  vi.mocked(haptic.tap).mockClear()
  render(
    <MemoryRouter>
      <PressLink to="/x">Туда</PressLink>
      <PressA href="https://e.com">Наружу</PressA>
    </MemoryRouter>,
  )
  const link = screen.getByRole('link', { name: 'Туда' })
  expect(link).toHaveAttribute('href', '/x')
  await userEvent.click(link)
  expect(haptic.tap).toHaveBeenCalledOnce()
  expect(screen.getByRole('link', { name: 'Наружу' })).toHaveAttribute('href', 'https://e.com')
})

test('button_with_haptic_false_skips_tap', async () => {
  vi.mocked(haptic.tap).mockClear()
  const onClick = vi.fn()
  render(<Button haptic={false} onClick={onClick}>Тихо</Button>)
  await userEvent.click(screen.getByRole('button', { name: 'Тихо' }))
  expect(onClick).toHaveBeenCalledOnce()
  expect(haptic.tap).not.toHaveBeenCalled()
})

test('check_input_hit_area_is_44px_around_24px_circle', () => {
  // в jsdom нет раскладки — проверяем размеры по классам: вход 44×44 (size-11), круг 24 (size-6)
  render(<Check checked={false} onChange={vi.fn()} aria-label="Отметить: Х" />)
  const input = screen.getByRole('checkbox', { name: 'Отметить: Х' })
  expect(input).toHaveClass('size-11', '-top-2.5', '-left-2.5')
  expect(input.parentElement).toHaveClass('size-6')
})

const down = (el: Element, y = 0) =>
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, isPrimary: true, clientX: 0, clientY: y })
const move = (el: Element, y: number) => fireEvent.pointerMove(el, { pointerId: 1, clientX: 0, clientY: y })
const up = (el: Element, y = 0) => fireEvent.pointerUp(el, { pointerId: 1, button: 0, clientX: 0, clientY: y })

test('button_haptic_on_pointerdown', () => {
  vi.mocked(haptic.tap).mockClear()
  const onClick = vi.fn()
  render(<Button onClick={onClick}>Ок</Button>)
  const b = screen.getByRole('button', { name: 'Ок' })
  down(b)
  // отклик на касании, а не на отпускании
  expect(haptic.tap).toHaveBeenCalledOnce()
  expect(onClick).not.toHaveBeenCalled()
  up(b)
  fireEvent.click(b)
  expect(onClick).toHaveBeenCalledOnce()
  expect(haptic.tap).toHaveBeenCalledOnce()
})

test('button_disabled_no_haptic', () => {
  vi.mocked(haptic.tap).mockClear()
  render(<Button disabled>Нельзя</Button>)
  down(screen.getByRole('button', { name: 'Нельзя' }))
  expect(haptic.tap).not.toHaveBeenCalled()
})

test('button_keeps_caller_pointerdown', () => {
  vi.mocked(haptic.tap).mockClear()
  const onPointerDown = vi.fn()
  render(<Button onPointerDown={onPointerDown}>Своё</Button>)
  down(screen.getByRole('button', { name: 'Своё' }))
  expect(onPointerDown).toHaveBeenCalledOnce()
  expect(haptic.tap).toHaveBeenCalledOnce()
})

test('press_link_haptic_not_on_scroll_start', async () => {
  vi.mocked(haptic.tap).mockClear()
  render(pressableLink)
  const el = screen.getByText('Карта')
  // палец лёг и поехал — это прокрутка списка, не нажатие
  down(el)
  move(el, 40)
  up(el, 40)
  await settle()
  expect(haptic.tap).not.toHaveBeenCalled()
})

test('press_link_haptic_on_hold_after_delay_once', async () => {
  vi.mocked(haptic.tap).mockClear()
  render(pressableLink)
  const el = screen.getByText('Карта')
  down(el)
  expect(haptic.tap).not.toHaveBeenCalled()
  // держат на месте — импульс уходит через HAPTIC_PRESS_DELAY_MS, не дожидаясь отпускания
  await new Promise((r) => setTimeout(r, HAPTIC_PRESS_DELAY_MS + 30))
  expect(haptic.tap).toHaveBeenCalledOnce()
  up(el)
  await settle()
  expect(haptic.tap).toHaveBeenCalledOnce()
})

test('press_link_haptic_on_quick_tap_at_pointerup', () => {
  vi.mocked(haptic.tap).mockClear()
  render(pressableLink)
  const el = screen.getByText('Карта')
  down(el)
  up(el)
  // короткий тап — сразу на отпускании, без ожидания таймера и кадра
  expect(haptic.tap).toHaveBeenCalledOnce()
})

test('press_a_scroll_no_haptic', async () => {
  vi.mocked(haptic.tap).mockClear()
  render(<PressA href="https://e.com">Наружу</PressA>)
  const a = screen.getByRole('link', { name: 'Наружу' })
  down(a)
  move(a, 40)
  up(a, 40)
  await settle()
  expect(haptic.tap).not.toHaveBeenCalled()
  // система отобрала жест (началась прокрутка) — тоже без импульса
  down(a)
  fireEvent.pointerCancel(a, { pointerId: 1 })
  await settle()
  expect(haptic.tap).not.toHaveBeenCalled()
})

test('press_link_haptic_not_on_click_alone', () => {
  vi.mocked(haptic.tap).mockClear()
  const onClick = vi.fn()
  render(
    <MemoryRouter>
      <PressLink to="/x" onClick={onClick}>Туда</PressLink>
    </MemoryRouter>,
  )
  // click без касания (клавиатура) — onClick вызывающего на месте, импульса нет
  fireEvent.click(screen.getByRole('link', { name: 'Туда' }))
  expect(onClick).toHaveBeenCalledOnce()
  expect(haptic.tap).not.toHaveBeenCalled()
})

const btn = (name: string) => screen.getByRole('button', { name })

test('button_variants_map_to_tokens', () => {
  render(
    <>
      <Button>Главная</Button>
      <Button variant="secondary">Вторая</Button>
      <Button variant="tertiary">Третья</Button>
      <Button variant="destructive">Удалить</Button>
    </>,
  )
  expect(btn('Главная')).toHaveClass('bg-action', 'text-action-ink', 'font-bold')
  expect(btn('Вторая')).toHaveClass('bg-fill', 'text-ink', 'font-semibold')
  expect(btn('Третья')).toHaveClass('bg-transparent', 'text-ink', 'font-semibold')
  expect(btn('Удалить')).toHaveClass('bg-fill', 'text-accent-text', 'font-semibold')
  for (const name of ['Главная', 'Вторая', 'Третья', 'Удалить']) {
    expect(btn(name).className).not.toMatch(/\bbg-accent\b|border-rule/)
  }
})

test('button_sizes_and_block', () => {
  render(
    <>
      <Button size="lg" block>Большая</Button>
      <Button>Средняя</Button>
      <Button size="sm">Малая</Button>
    </>,
  )
  expect(btn('Большая')).toHaveClass('min-h-13', 'rounded-(--radius-control)', 'text-headline', 'w-full')
  expect(btn('Средняя')).toHaveClass('min-h-11', 'rounded-(--radius-inner)', 'text-body')
  expect(btn('Средняя')).not.toHaveClass('w-full')
  expect(btn('Малая')).toHaveClass('min-h-8.5', 'text-subhead')
})

test('button_pending_is_busy_and_disabled', () => {
  vi.mocked(haptic.tap).mockClear()
  const onClick = vi.fn()
  render(<Button pending onClick={onClick}>Сохранить</Button>)
  // имя кнопки остаётся (текст прозрачный, ширина сохранена), спиннер — вместо него
  const b = btn('Сохранить')
  expect(b).toHaveAttribute('aria-busy', 'true')
  expect(b).toBeDisabled()
  expect(b.querySelector('[data-spinner]')).toHaveClass('motion-safe:animate-spin')
  down(b)
  fireEvent.click(b)
  expect(haptic.tap).not.toHaveBeenCalled()
  expect(onClick).not.toHaveBeenCalled()
})

test('button_sm_has_44px_hit_area', () => {
  render(<Button size="sm">Пригласить</Button>)
  // видимая 34px, зона нажатия — псевдоэлемент не меньше 44×44 по центру
  expect(btn('Пригласить')).toHaveClass('relative', 'before:absolute', 'before:min-h-11', 'before:min-w-11')
})

test('button_icon_sits_before_text', () => {
  render(<Button icon={<svg data-testid="плюс" />}>Предложить</Button>)
  const b = btn('Предложить')
  expect(b.firstElementChild?.contains(screen.getByTestId('плюс'))).toBe(true)
})

test('icon_button_is_44_circle_with_label', async () => {
  vi.mocked(haptic.tap).mockClear()
  const onClick = vi.fn()
  render(<IconButton label="Ещё" icon={<svg />} onClick={onClick} />)
  const b = btn('Ещё')
  expect(b).toHaveClass('size-11', 'rounded-full')
  await userEvent.click(b)
  expect(onClick).toHaveBeenCalledOnce()
  expect(haptic.tap).toHaveBeenCalledOnce()
})

const VIEWS = [
  { value: 'feed', label: 'Лента' },
  { value: 'archive', label: 'Архив' },
] as const

function SegHost({ block = false }: { block?: boolean }) {
  const [v, setV] = useState<'feed' | 'archive'>('feed')
  return <Segmented<'feed' | 'archive'> label="Вид" value={v} options={VIEWS} onChange={setV} block={block} />
}

test('segmented_selected_is_not_red', async () => {
  vi.mocked(haptic.tick).mockClear()
  render(<SegHost />)
  const group = screen.getByRole('group', { name: 'Вид' })
  expect(group).toHaveClass('bg-fill')
  expect(group.outerHTML).not.toMatch(/accent/)
  const on = btn('Лента')
  expect(on).toHaveAttribute('aria-pressed', 'true')
  expect(on.querySelector('[data-thumb]')).toHaveClass('bg-thumb')
  expect(on).toHaveClass('text-ink', 'font-semibold')
  expect(btn('Архив')).toHaveClass('text-ink-2', 'font-medium')
  expect(btn('Архив').querySelector('[data-thumb]')).toBeNull()
  await userEvent.click(btn('Архив'))
  expect(btn('Архив')).toHaveAttribute('aria-pressed', 'true')
  expect(btn('Архив').querySelector('[data-thumb]')).not.toBeNull()
  expect(haptic.tick).toHaveBeenCalledOnce()
})

test('segmented_block_fills_width', () => {
  render(<SegHost block />)
  expect(screen.getByRole('group', { name: 'Вид' })).toHaveClass('flex', 'w-full')
  expect(btn('Лента')).toHaveClass('flex-1')
})

test('segmented_thumbs_have_own_layout_id', () => {
  render(
    <>
      <Segmented label="А" value="feed" options={VIEWS} onChange={vi.fn()} />
      <Segmented label="Б" value="feed" options={VIEWS} onChange={vi.fn()} />
    </>,
  )
  const ids = screen.getAllByRole('button', { name: 'Лента' }).map((b) => b.querySelector('[data-thumb]')?.getAttribute('data-layout-id'))
  expect(ids[0]).toBeTruthy()
  expect(ids[0]).not.toBe(ids[1])
})

test('segmented_thumb_static_with_reduced_motion', () => {
  vi.mocked(useReducedMotion).mockReturnValue(true)
  render(<SegHost />)
  const thumb = btn('Лента').querySelector('[data-thumb]')
  expect(JSON.parse(thumb?.getAttribute('data-transition') ?? 'null')).toEqual({ duration: 0 })
  vi.mocked(useReducedMotion).mockReturnValue(false)
  cleanup()
  render(<SegHost />)
  const moving = JSON.parse(btn('Лента').querySelector('[data-thumb]')?.getAttribute('data-transition') ?? 'null')
  expect(moving.type).toBe('spring')
  vi.mocked(useReducedMotion).mockReset()
})

test('segmented_disabled_option_shows_reason', async () => {
  vi.mocked(haptic.tick).mockClear()
  const onChange = vi.fn()
  render(
    <Segmented
      label="Баннер хака"
      value="none"
      options={[
        { value: 'none', label: 'Без баннера' },
        { value: 'site', label: 'С сайта', disabled: true, reason: 'На сайте хака нет картинки' },
      ]}
      onChange={onChange}
    />,
  )
  const off = btn('С сайта')
  expect(off).toHaveAttribute('aria-disabled', 'true')
  expect(off).toHaveAccessibleDescription('На сайте хака нет картинки')
  expect(screen.getByText('На сайте хака нет картинки')).toBeVisible()
  await userEvent.click(off)
  expect(onChange).not.toHaveBeenCalled()
  expect(haptic.tick).not.toHaveBeenCalled()
  expect(off).toHaveAttribute('aria-pressed', 'false')
})

test('check_checked_uses_ink', () => {
  render(<Check checked onChange={vi.fn()} aria-label="Отметить: Х" />)
  const circle = screen.getByRole('checkbox', { name: 'Отметить: Х' }).nextElementSibling
  expect(circle).toHaveClass('bg-ink', 'text-bg', 'border-ink')
  expect(circle?.className).not.toMatch(/accent/)
})

test('check_sm_is_18px_with_44px_hit_area', () => {
  render(<Check size="sm" checked={false} onChange={vi.fn()} aria-label="Отметить: Аня" />)
  const input = screen.getByRole('checkbox', { name: 'Отметить: Аня' })
  // 18px круг, вход 44×44 вокруг: (44 − 18) / 2 = 13px = 3.25 шага
  expect(input).toHaveClass('size-11', '-top-3.25', '-left-3.25')
  expect(input.parentElement).toHaveClass('size-4.5')
})

test('check_read_only_is_an_image_not_input', () => {
  render(<Check readOnly size="sm" checked aria-label="Аня отметилась" />)
  expect(screen.queryByRole('checkbox')).toBeNull()
  const img = screen.getByRole('img', { name: 'Аня отметилась' })
  expect(img).toHaveClass('size-4.5')
  expect(img.querySelector('.bg-ink')).not.toBeNull()
})

test('switch_is_role_switch_and_ticks', async () => {
  vi.mocked(haptic.tick).mockClear()
  function Host() {
    const [on, setOn] = useState(false)
    return <Switch checked={on} onChange={setOn} aria-label="Важное" />
  }
  render(<Host />)
  const sw = screen.getByRole('switch', { name: 'Важное' })
  expect(sw).toHaveAttribute('aria-checked', 'false')
  await userEvent.click(sw)
  expect(sw).toHaveAttribute('aria-checked', 'true')
  expect(haptic.tick).toHaveBeenCalledOnce()
  expect(sw.querySelector('[data-track]')).toHaveClass('bg-ink')
  const knob = sw.querySelector('[data-knob]')
  expect(knob).toHaveClass('bg-thumb', 'motion-reduce:transition-none')
  expect(knob?.className).not.toMatch(/transition-all/)
})

test('chip_has_no_hot_tone', () => {
  render(
    <>
      <Chip tone="deadline">закрывается скоро</Chip>
      <Chip tone="strong">участвуем</Chip>
      <Chip tone="muted">завершён</Chip>
      <Chip>рассматриваем</Chip>
      <Chip tone="ai">ИИ</Chip>
      <Chip dot="var(--color-team-2)">Команда А</Chip>
    </>,
  )
  expect(screen.getByText('закрывается скоро')).toHaveClass('bg-accent-soft', 'text-accent-text')
  expect(screen.getByText('участвуем')).toHaveClass('bg-ink', 'text-bg')
  expect(screen.getByText('завершён')).toHaveClass('bg-fill', 'text-muted')
  expect(screen.getByText('рассматриваем')).toHaveClass('bg-fill', 'text-ink-2')
  expect(screen.getByText('ИИ')).toHaveClass('bg-ai-soft', 'text-ai')
  const dot = screen.getByText('Команда А').querySelector('[data-dot]')
  expect(dot).toHaveAttribute('aria-hidden', 'true')
  expect(dot).toHaveStyle({ background: 'var(--color-team-2)' })
  // @ts-expect-error сплошного красного чипа больше нет
  render(<Chip tone="hot">x</Chip>)
})

test('titles_use_scale_and_clamp_long_names', () => {
  render(
    <>
      <ScreenTitle>Пул</ScreenTitle>
      <DetailTitle>Очень длинное название хакатона</DetailTitle>
      <SheetTitle>Хак в шторке</SheetTitle>
    </>,
  )
  expect(screen.getByRole('heading', { level: 1, name: 'Пул' })).toHaveClass('text-display')
  const detail = screen.getByRole('heading', { level: 1, name: 'Очень длинное название хакатона' })
  expect(detail).toHaveClass('text-title-1', 'line-clamp-4')
  expect(screen.getByRole('heading', { level: 2, name: 'Хак в шторке' })).toHaveClass('text-title-2', 'line-clamp-4')
})

test('section_title_is_title3_with_action', () => {
  render(
    <Section title="Состав" action={<button type="button">Все</button>}>
      <p>Иван</p>
    </Section>,
  )
  expect(screen.getByRole('heading', { level: 2, name: 'Состав' })).toHaveClass('text-title-3')
  expect(screen.getByRole('button', { name: 'Все' })).toBeInTheDocument()
})

test('overline_with_team_dot', () => {
  const { container } = render(<Overline dot="var(--color-team-0)">Байтовые волки</Overline>)
  expect(screen.getByText('Байтовые волки')).toBeInTheDocument()
  const dot = container.querySelector<HTMLElement>('[data-dot]')
  expect(dot).toHaveAttribute('aria-hidden', 'true')
  expect(dot?.style.background).toBe('var(--color-team-0)')
})

test('field_plain_children_keep_label_as_name', () => {
  render(
    <Field label="Название" hint="Как на сайте">
      <input className={inputCls} />
    </Field>,
  )
  const input = screen.getByRole('textbox', { name: 'Название' })
  expect(input).toBeInTheDocument()
  expect(screen.getByText('Как на сайте')).toBeInTheDocument()
})

test('field_render_prop_wires_hint_error_to_input', () => {
  const { rerender } = render(
    <Field label="Ссылка" hint="https://…">
      {(a) => <input className={inputCls} id={a.id} aria-describedby={a.describedBy} aria-invalid={a.invalid} />}
    </Field>,
  )
  const input = screen.getByRole('textbox', { name: 'Ссылка' })
  expect(input).toHaveAccessibleDescription('https://…')
  expect(input).not.toHaveAttribute('aria-invalid')
  rerender(
    <Field label="Ссылка" hint="https://…" error="Нужна ссылка">
      {(a) => <input className={inputCls} id={a.id} aria-describedby={a.describedBy} aria-invalid={a.invalid} />}
    </Field>,
  )
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveAccessibleDescription('https://… Нужна ссылка')
  expect(screen.getByText('Нужна ссылка')).toHaveClass('text-accent-text')
})

test('input_cls_uses_control_radius_and_min_height', () => {
  expect(inputCls).toContain('rounded-(--radius-control)')
  expect(inputCls).toContain('min-h-12')
  expect(inputCls).not.toMatch(/(^|\s)h-\d/)
})

// --- «Назад» внутри экрана — только вне Telegram: там есть своя кнопка ---
test('back_link_hidden_in_telegram', () => {
  isTMA.mockReturnValue(true)
  try {
    render(<MemoryRouter><BackLink to="/teams">Команды</BackLink></MemoryRouter>)
    expect(screen.queryByRole('link', { name: 'Команды' })).toBeNull()
  } finally {
    isTMA.mockReturnValue(false)
  }
})

test('back_link_shown_outside_telegram', () => {
  render(<MemoryRouter><BackLink to="/teams">Команды</BackLink></MemoryRouter>)
  expect(screen.getByRole('link', { name: 'Команды' })).toHaveAttribute('href', '/teams')
})
