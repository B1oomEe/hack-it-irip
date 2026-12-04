import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderUi } from '../test/utils'
import ChatSheet from './ChatSheet'

const { openTgLink } = vi.hoisted(() => ({ openTgLink: vi.fn() }))
vi.mock('../lib/telegram', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openTgLink,
}))

const BIND = 'https://t.me/hackit_bot?startgroup=bind-1'
const TITLE = 'Чат команды'

beforeEach(() => openTgLink.mockClear())

async function sheet() {
  return screen.findByRole('dialog', { name: TITLE })
}

test('chat_sheet_captain_opens_bind_link', async () => {
  renderUi(<ChatSheet team={{ has_chat: false, bind_url: BIND }} onClose={() => {}} />)
  const s = await sheet()
  expect(within(s).getByRole('heading', { name: TITLE })).toBeInTheDocument()
  expect(
    within(s).getByText(
      'Привяжите групповой чат команды — туда будут приходить анонсы участия, итоги и важные заметки.',
    ),
  ).toBeInTheDocument()
  const steps = within(s).getAllByRole('listitem')
  expect(steps).toHaveLength(2)
  expect(steps[0]).toHaveTextContent('Нажмите кнопку и выберите чат команды.')
  expect(steps[1]).toHaveTextContent('Бот добавится и привяжет чат сам.')
  expect(within(s).getByText('Бот уже в чате? Отправьте там команду /bindchat.')).toBeInTheDocument()
  const add = within(s).getByRole('button', { name: 'Добавить бота в чат' })
  // главное действие — красная primary lg
  expect(add).toHaveClass('bg-action', 'min-h-13')
  await userEvent.click(add)
  expect(openTgLink).toHaveBeenCalledExactlyOnceWith(BIND)
})

test('chat_sheet_member_no_button', async () => {
  // участнику сервер ссылку не отдаёт
  renderUi(<ChatSheet team={{ has_chat: false, bind_url: null }} onClose={() => {}} />)
  const s = await sheet()
  expect(within(s).getByText('Чат ещё не привязан. Привязать его может капитан.')).toBeInTheDocument()
  expect(within(s).queryByRole('button', { name: 'Добавить бота в чат' })).toBeNull()
  expect(within(s).queryByRole('button', { name: 'Привязать другой чат' })).toBeNull()
  expect(within(s).queryByText(/bindchat/)).toBeNull()
  expect(within(s).queryByRole('listitem')).toBeNull()
})

test('chat_sheet_bound_offers_rebind', async () => {
  renderUi(<ChatSheet team={{ has_chat: true, bind_url: BIND }} onClose={() => {}} />)
  const s = await sheet()
  expect(within(s).getByText('Чат привязан. Анонсы участия, итоги и важные заметки приходят туда.')).toBeInTheDocument()
  expect(within(s).queryByRole('button', { name: 'Добавить бота в чат' })).toBeNull()
  const rebind = within(s).getByRole('button', { name: 'Привязать другой чат' })
  // не главное действие: вторичная, не красная
  expect(rebind).not.toHaveClass('bg-action')
  expect(rebind).toHaveClass('min-h-13')
  await userEvent.click(rebind)
  expect(openTgLink).toHaveBeenCalledExactlyOnceWith(BIND)
})

test('chat_sheet_bound_member_text_only', async () => {
  renderUi(<ChatSheet team={{ has_chat: true }} onClose={() => {}} />)
  const s = await sheet()
  expect(within(s).getByText('Чат привязан. Анонсы участия, итоги и важные заметки приходят туда.')).toBeInTheDocument()
  expect(within(s).queryByRole('button', { name: 'Привязать другой чат' })).toBeNull()
})
