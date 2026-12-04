import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { Avatar, Fact, List, Row, SearchField, TeamDot } from './list'

vi.mock('../lib/haptics', () => ({ haptic: { tap: vi.fn(), tick: vi.fn() } }))
import { haptic } from '../lib/haptics'

beforeEach(() => vi.mocked(haptic.tap).mockClear())

function Where() {
  const loc = useLocation()
  return <p data-testid="where">{`${loc.pathname} ${JSON.stringify(loc.state)}`}</p>
}

test('row_with_to_is_one_link_for_whole_row', async () => {
  render(
    <MemoryRouter>
      <List title="Команды">
        <Row to="/teams/3" state={{ from: 'list' }} title="Байтовые волки" subtitle="2 хакатона" />
      </List>
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
  const links = screen.getAllByRole('link')
  expect(links).toHaveLength(1)
  const [link] = links
  expect(link).toHaveAttribute('href', '/teams/3')
  expect(within(link).getByText('Байтовые волки')).toBeInTheDocument()
  expect(within(link).getByText('2 хакатона')).toBeInTheDocument()
  // строка — сама ссылка на всю ширину, а не текст внутри мёртвого паддинга
  expect(link.parentElement?.tagName).toBe('LI')
  expect(link.querySelector('[data-chevron]')).not.toBeNull()
  await userEvent.click(link)
  expect(screen.getByTestId('where')).toHaveTextContent('/teams/3 {"from":"list"}')
})

test('row_with_href_opens_new_tab_with_ext_icon', () => {
  render(
    <List>
      <Row href="https://example.com/reg" title="Регистрация" />
    </List>,
  )
  const link = screen.getByRole('link', { name: 'Регистрация' })
  expect(link).toHaveAttribute('href', 'https://example.com/reg')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link.getAttribute('rel')).toContain('noopener')
  expect(link.querySelector('[data-external]')).not.toBeNull()
  expect(link.querySelector('[data-chevron]')).toBeNull()
})

test('row_press_haptic_once', async () => {
  const onClick = vi.fn()
  render(
    <MemoryRouter>
      <List>
        <Row onClick={onClick} title="Тема" />
        <Row to="/x" title="Туда" />
      </List>
    </MemoryRouter>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Тема' }))
  expect(onClick).toHaveBeenCalledOnce()
  expect(haptic.tap).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('link', { name: 'Туда' }))
  expect(haptic.tap).toHaveBeenCalledTimes(2)
})

test('row_without_action_is_static_item', () => {
  render(
    <List aria-label="Состав">
      <Row title="Иван" trailing="капитан" />
    </List>,
  )
  const list = screen.getByRole('list', { name: 'Состав' })
  expect(within(list).getByRole('listitem')).toHaveTextContent('Иванкапитан')
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
})

test('row_tones_action_and_destructive', () => {
  render(
    <List>
      <Row tone="action" onClick={() => {}} title="Пригласить" />
      <Row tone="destructive" onClick={() => {}} title="Покинуть команду" />
    </List>,
  )
  const add = screen.getByRole('button', { name: 'Пригласить' })
  expect(add.querySelector('[data-plus]')).not.toBeNull()
  expect(add.querySelector('[data-chevron]')).toBeNull()
  const leave = screen.getByRole('button', { name: 'Покинуть команду' })
  expect(leave.className).toContain('text-accent-text')
  expect(leave.className).toContain('justify-center')
})

test('list_renders_title_and_footer', () => {
  render(
    <List title="Ссылки" action={<button type="button">Все</button>} footer="Видны всей команде.">
      <Row title="Чат" />
    </List>,
  )
  expect(screen.getByRole('heading', { level: 2, name: 'Ссылки' })).toBeInTheDocument()
  expect(screen.getByRole('list', { name: 'Ссылки' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Все' })).toBeInTheDocument()
  expect(screen.getByText('Видны всей команде.')).toBeInTheDocument()
})

function Search() {
  const [q, setQ] = useState('')
  return <SearchField value={q} onChange={setQ} />
}

test('search_field_clear_button', async () => {
  render(<Search />)
  const input = screen.getByRole('searchbox', { name: 'Поиск' })
  expect(input).toHaveAttribute('placeholder', 'Поиск')
  expect(input).toHaveAttribute('enterkeyhint', 'search')
  expect(screen.queryByRole('button', { name: 'Очистить поиск' })).toBeNull()
  await userEvent.type(input, 'волки')
  expect(input).toHaveValue('волки')
  await userEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }))
  expect(input).toHaveValue('')
  expect(input).toHaveFocus()
  expect(screen.queryByRole('button', { name: 'Очистить поиск' })).toBeNull()
})

test('avatar_initials', () => {
  const { container } = render(
    <>
      <Avatar name="Робот Каталога" />
      <Avatar name="иван" />
      <Avatar name="@ivan" />
      <Avatar name="  Агент   Модуля Демо " />
    </>,
  )
  const texts = Array.from(container.querySelectorAll('[data-avatar]')).map((e) => e.textContent)
  expect(texts).toEqual(['РК', 'И', 'I', 'АМ'])
})

test('fact_label_column_and_unclamped_value', () => {
  render(
    <List aria-label="О хакатоне">
      <Fact label="Организатор">Министерство цифрового развития, связи и массовых коммуникаций</Fact>
      <Fact label="Регистрация до" num tone="deadline">
        3 ноя, 23:59
      </Fact>
    </List>,
  )
  const rows = within(screen.getByRole('list', { name: 'О хакатоне' })).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(screen.getByText('Организатор')).toHaveClass('w-32', 'whitespace-nowrap', 'text-muted')
  const value = screen.getByText(/Министерство/)
  expect(value).not.toHaveClass('line-clamp-2')
  expect(screen.getByText('3 ноя, 23:59')).toHaveClass('text-accent-text')
  expect(screen.getByText('3 ноя, 23:59')).toHaveAttribute('data-num')
})

test('row_wrap_shows_full_title_and_subtitle', () => {
  render(
    <List aria-label="Кейсы">
      <Row wrap title="Кейс" subtitle="Длинное описание кейса" />
      <Row title="Обычная" subtitle="строка" />
    </List>,
  )
  expect(screen.getByText('Кейс')).not.toHaveClass('line-clamp-2')
  expect(screen.getByText('Длинное описание кейса')).not.toHaveClass('line-clamp-2')
  expect(screen.getByText('Обычная')).toHaveClass('line-clamp-2')
})

test('list_search_above_group_and_empty_replaces_it', () => {
  const { rerender } = render(
    <List title="Все команды" search={<input aria-label="Поиск" />}>
      <Row title="Альфа" />
    </List>,
  )
  const search = screen.getByRole('textbox', { name: 'Поиск' })
  const group = screen.getByRole('list', { name: 'Все команды' })
  // поле — под заголовком, над группой
  expect(search.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  rerender(
    <List title="Все команды" empty={<p>Ничего не нашли</p>}>
      {[]}
    </List>,
  )
  expect(screen.queryByRole('list', { name: 'Все команды' })).toBeNull()
  expect(screen.getByText('Ничего не нашли')).toBeInTheDocument()
})

test('team_dot_paints_team_color', () => {
  const { container } = render(<TeamDot color={10} />)
  const dot = container.querySelector('[data-dot]') as HTMLElement
  expect(dot).toHaveAttribute('aria-hidden', 'true')
  // палитра из восьми цветов — по кругу
  expect(dot.style.background).toBe('var(--color-team-2)')
})

test('row_accessory_beside_link_not_inside', async () => {
  const onMore = vi.fn()
  render(
    <List title="Ссылки">
      <Row
        href="https://github.com/team"
        title="Репозиторий"
        subtitle="github.com"
        accessory={<button type="button" aria-label="Ещё: Репозиторий" onClick={onMore} />}
      />
    </List>,
  )
  const link = screen.getByRole('link', { name: /Репозиторий/ })
  const more = screen.getByRole('button', { name: 'Ещё: Репозиторий' })
  // кнопка — соседка ссылки в той же строке: не вложенный интерактив
  expect(link.contains(more)).toBe(false)
  expect(more.closest('li')).toBe(link.closest('li'))
  await userEvent.click(more)
  expect(onMore).toHaveBeenCalledTimes(1)
})
