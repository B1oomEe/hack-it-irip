import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, it, vi } from 'vitest'
import { server } from '../../src/test/setup'
import { App } from './App'
import { Docs } from './ApiDocs'

const path = '*/api/integration/v1/hackathons'
const one = { id: 33, title: 'Город', organizer: 'Кафедра', format: 'online', location: '',
  starts_on: '2031-04-04', ends_on: null, registration_deadline: null }
const detail = { ...one, website: null, registration_url: null, description: '<i>Тема</i>',
  prize: '', team_size: '', cases: [], stages: [] }
const page = { items: [one], limit: 20, offset: 0, total: 1 }
const search = () => screen.getByRole('searchbox')
const button = (name: string) => screen.getByRole('button', { name })

afterEach(() => {
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

it('запоминает поиск, фильтр и страницу при переходах и не считает старт сроком', async () => {
  const user = userEvent.setup()
  server.use(http.get(path, ({ request }) => {
    const p = new URL(request.url).searchParams
    return HttpResponse.json({ ...page, total: 21, offset: Number(p.get('offset')) })
  }), http.get(`${path}/33`, () => HttpResponse.json(detail)))
  render(<App />)
  await screen.findByText('Город')
  await user.selectOptions(screen.getByLabelText('Формат'), 'online')
  await user.type(search(), 'Горо{Enter}')
  await user.click(await screen.findByText('Далее'))
  await user.click(await screen.findByRole('link', { name: 'Город' }))
  await screen.findByRole('heading', { name: 'Город' })
  expect(screen.getByText('<i>Тема</i>')).toBeVisible()
  expect(screen.getByText('Срок регистрации не указан')).toBeVisible()
  expect(screen.queryByText('Регистрация у организатора')).toBeNull()
  await user.click(screen.getByText('Кейсы'))
  expect(screen.getByText('Кейсы не опубликованы')).toBeVisible()
  await user.click(screen.getByRole('link', { name: 'К каталогу' }))
  expect(await screen.findByText('Город')).toBeVisible()
  expect(search()).toHaveValue('Горо')
  expect(screen.getByLabelText('Формат')).toHaveValue('online')
  expect(location.hash).toContain('offset=20')
})

it('отличает ошибку, пустую базу и отсутствие результатов', async () => {
  const user = userEvent.setup()
  let error = true
  server.use(http.get(path, () => error ? HttpResponse.json({}, { status: 500 })
    : HttpResponse.json({ ...page, items: [], total: 0 })))
  render(<App />)
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить')
  error = false
  await user.click(button('Повторить'))
  expect(await screen.findByText('Опубликованных хакатонов пока нет')).toBeVisible()
  await user.type(search(), 'ничего{Enter}')
  expect(await screen.findByText('По вашему запросу ничего не найдено')).toBeVisible()
  await user.click(button('Сбросить фильтры'))
  expect(await screen.findByText('Опубликованных хакатонов пока нет')).toBeVisible()
})

it('прямая ссылка: после 404 убирает ранее доступную карточку', async () => {
  history.replaceState(null, '', '/sdo/#/33')
  const user = userEvent.setup()
  let visible = true
  server.use(http.get(`${path}/33`, () => visible ? HttpResponse.json({ ...detail,
    registration_url: 'https://example.org/reg', registration_deadline: '2030-01-31T23:15:00Z' })
    : HttpResponse.json({}, { status: 404 })))
  render(<App />)
  expect(await screen.findByText(/02:15 МСК/)).toBeVisible()
  expect(screen.getByText('Регистрация у организатора')).toHaveAttribute('href', 'https://example.org/reg')
  visible = false
  await user.click(button('Обновить'))
  expect(await screen.findByText('Хакатон недоступен')).toBeVisible()
  expect(screen.queryByText('Город')).toBeNull()
})

it('поздний ответ на предыдущий запрос не заменяет результаты нового', async () => {
  const user = userEvent.setup()
  let resolve!: (r: Response) => void
  const late = new Promise<Response>(r => { resolve = r })
  const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(late)
    .mockResolvedValueOnce(Response.json(page))
  render(<App />)
  expect(screen.getByText('Загрузка…')).toBeVisible()
  await user.type(search(), 'новый{Enter}')
  expect(await screen.findByText('Город')).toBeVisible()
  resolve(Response.json({ ...page, items: [{ ...one, title: 'Старый' }] }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  expect(screen.queryByText('Старый')).toBeNull()
})

it('справка выполняет только два GET на том же origin без авторизации', async () => {
  const user = userEvent.setup()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(page))
    .mockResolvedValueOnce(Response.json(detail))
  render(<Docs />)
  expect(screen.getByText('Скачать OpenAPI 3.1')).toHaveAttribute('href', '/sdo/docs/openapi.yaml')
  await user.click(button('Получить список'))
  await screen.findByText(/Кафедра/)
  await user.type(screen.getByLabelText('ID хакатона'), '33')
  await user.click(button('Получить карточку'))
  await screen.findByText(/Тема/)
  const calls = fetch.mock.calls
  expect(calls.map(([url]) => String(url).split('?')[0])).toEqual([path.slice(1), `${path.slice(1)}/33`])
  for (const [, init] of calls) {
    expect(init?.headers).toBeUndefined()
    expect(init?.credentials).toBe('omit')
    expect(init?.method ?? 'GET').toBe('GET')
  }
})
