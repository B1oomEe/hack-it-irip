import { errorText, unwrap } from './api'

const resp = (status: number) => new Response(null, { status })

test('unwrap_prefers_server_detail_string', () => {
  expect(() => unwrap({ error: { detail: 'Капитан не может выйти' }, response: resp(409) }, 'Не удалось')).toThrow('Капитан не может выйти')
})

test('unwrap_takes_first_validation_message', () => {
  const error = { detail: [{ loc: ['body', 'title'], msg: 'String should have at least 1 character', type: 'string_too_short' }] }
  expect(() => unwrap({ error, response: resp(422) }, 'Не удалось')).toThrow('String should have at least 1 character')
})

test('unwrap_falls_back_to_message', () => {
  expect(() => unwrap({ error: 'oops', response: resp(500) }, 'Не удалось')).toThrow('Не удалось')
  expect(errorText(undefined, 'Запасной')).toBe('Запасной')
})

test('unwrap_returns_data_on_success', () => {
  expect(unwrap({ data: { a: 1 }, response: resp(200) }, 'x')).toEqual({ a: 1 })
})

// --- ApiError, humanError, повторы ---
import { http, HttpResponse } from 'msw'
import { api, fetchKeepalive } from '../api/client'
import { server } from '../test/setup'
import { ApiError, humanError, RETRY_DELAY_MS, shouldRetry } from './api'

const json = (status: number, body: unknown) =>
  ({ error: body, response: new Response(JSON.stringify(body), { status }) })

function thrown(fn: () => unknown): unknown {
  try {
    fn()
  } catch (e) {
    return e
  }
  throw new Error('не бросило')
}

test('api_error_message_is_server_text', () => {
  const e = thrown(() => unwrap(json(409, { detail: 'Команда уже взяла этот хакатон' }), 'Не удалось'))
  expect(e).toBeInstanceOf(ApiError)
  expect(e).toMatchObject({
    message: 'Команда уже взяла этот хакатон', status: 409, detail: 'Команда уже взяла этот хакатон', kind: 'conflict',
  })
  // без detail — прежний запасной текст, detail пуст
  const plain = thrown(() => unwrap({ error: 'Internal Server Error', response: resp(500) }, 'Не удалось загрузить пул'))
  expect(plain).toMatchObject({ message: 'Не удалось загрузить пул', status: 500, detail: null, kind: 'server' })
})

test('api_error_kind_by_status', () => {
  const kind = (status: number) => (thrown(() => unwrap({ error: {}, response: resp(status) }, 'x')) as ApiError).kind
  expect([400, 401, 403, 404, 409, 410, 422, 500, 502, 503].map(kind)).toEqual([
    'invalid', 'auth', 'forbidden', 'notFound', 'conflict', 'invalid', 'invalid', 'server', 'server', 'server',
  ])
})

test('human_error_hides_server_text', () => {
  const e = thrown(() => unwrap(json(500, { detail: 'Internal Server Error' }), 'Не удалось загрузить пул'))
  expect(humanError(e)).toBe('Сервер не ответил. Попробуйте ещё раз через минуту.')
})

test('human_error_keeps_russian_conflict', () => {
  const e = thrown(() => unwrap(json(409, { detail: 'Команда уже взяла этот хакатон' }), 'x'))
  expect(humanError(e)).toBe('Команда уже взяла этот хакатон')
})

test('human_error_keeps_russian_400_domain_error', () => {
  const e = thrown(() => unwrap(json(400, { detail: 'Дата окончания раньше начала' }), 'x'))
  expect(humanError(e)).toBe('Дата окончания раньше начала')
})

test('human_error_hides_english_detail', () => {
  const error = { detail: [{ loc: ['body', 'title'], msg: 'field required', type: 'missing' }] }
  const e = thrown(() => unwrap(json(422, error), 'x'))
  expect(humanError(e)).toBe('Не получилось. Проверьте данные и попробуйте ещё раз.')
})

test('human_error_texts_by_kind', () => {
  const human = (status: number, detail?: string) =>
    humanError(thrown(() => unwrap(json(status, detail ? { detail } : {}), 'x')))
  expect(human(404, 'Not Found')).toBe('Не нашли — возможно, это удалили или ссылка устарела.')
  expect(human(404, 'Участие не найдено')).toBe('Участие не найдено')
  expect(human(403)).toBe('Нет доступа.')
  expect(human(409)).toBe('Не получилось. Проверьте данные и попробуйте ещё раз.')
  // 502 — русский текст сервера о сбое внешнего источника показываем
  expect(human(502, 'Сайт хакатона не ответил')).toBe('Сайт хакатона не ответил')
  // 500 и с русским detail — общий текст
  expect(human(500, 'Что-то сломалось')).toBe('Сервер не ответил. Попробуйте ещё раз через минуту.')
})

test('human_error_not_api_error', () => {
  expect(humanError(new Error('Нет прав на эту отметку'))).toBe('Нет прав на эту отметку')
  expect(humanError(new TypeError('x is undefined'))).toBe('Сервер не ответил. Попробуйте ещё раз через минуту.')
  expect(humanError('строка')).toBe('Сервер не ответил. Попробуйте ещё раз через минуту.')
})

test('human_error_network', async () => {
  server.use(http.get('*/api/me', () => HttpResponse.error()))
  const e = await api.GET('/api/me').then(
    () => null,
    (err: unknown) => err,
  )
  expect(e).toBeInstanceOf(ApiError)
  expect(e).toMatchObject({ kind: 'network', status: 0, detail: null })
  expect(humanError(e)).toBe('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.')
  expect((e as Error).message).toBe('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.')
})

test('fetch_abort_is_not_network_error', async () => {
  server.use(http.get('*/api/me', () => new Promise(() => {})))
  const ctrl = new AbortController()
  const p = api.GET('/api/me', { signal: ctrl.signal })
  ctrl.abort()
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  )
  expect(e).not.toBeInstanceOf(ApiError)
  expect((e as Error).name).toBe('AbortError')
})

test('query_retries_once_only_on_network_or_5xx', () => {
  const err = (status: number) => thrown(() => unwrap({ error: {}, response: resp(status) }, 'x'))
  const network = new ApiError('x', { status: 0, detail: null, kind: 'network' })
  expect(shouldRetry(0, err(404))).toBe(false)
  expect(shouldRetry(0, err(401))).toBe(false)
  expect(shouldRetry(0, err(409))).toBe(false)
  expect(shouldRetry(0, err(503))).toBe(true)
  expect(shouldRetry(0, network)).toBe(true)
  expect(shouldRetry(1, err(503))).toBe(false)
  expect(shouldRetry(1, network)).toBe(false)
  expect(shouldRetry(0, new Error('x'))).toBe(false)
  expect(RETRY_DELAY_MS).toBe(800)
})

test('fetch_keepalive_sends_auth_and_keepalive', async () => {
  vi.stubEnv('VITE_DEV_INIT_DATA', 'query_id=AAH&hash=abc')
  const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
  await fetchKeepalive('DELETE', '/api/notes/3')
  const [url, init] = spy.mock.calls[0] as [string, RequestInit]
  expect(url).toMatch(/\/api\/notes\/3$/)
  expect(init).toMatchObject({ method: 'DELETE', keepalive: true })
  expect(new Headers(init.headers).get('Authorization')).toBe('tma query_id=AAH&hash=abc')
  spy.mockRestore()
  vi.unstubAllEnvs()
})
