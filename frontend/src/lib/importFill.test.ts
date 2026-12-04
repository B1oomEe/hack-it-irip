import { emptyDraft, MAIN_STAGE } from './draft'
import { aiFilledKeys, FILL_FIELDS, fillValue, filledCount, typeTicks, TYPE_MAX_TICKS } from './importFill'

const base = () => emptyDraft('https://x.ru/h')

test('fill_fields_follow_mockup_order', () => {
  expect(FILL_FIELDS.map((f) => f.label)).toEqual([
    'Название', 'Организатор', 'Даты', 'Регистрация до', 'Формат и место', 'Призовой фонд', 'Размер команды',
    'Ссылка регистрации', 'Описание', 'Этапы и дела', 'Кейсы',
  ])
  expect(FILL_FIELDS.find((f) => f.key === 'dates')?.draft).toEqual(['starts_on', 'ends_on'])
  expect(FILL_FIELDS.find((f) => f.key === 'registration')?.draft).toEqual(['registration_closes_at'])
})

test('ai_filled_keys_skip_empty', () => {
  const d = { ...base(), title: 'Хак', organizer: '  ', starts_on: '2026-12-01', website: 'https://x.ru/h' }
  const keys = aiFilledKeys(d)
  expect(keys.has('title')).toBe(true)
  expect(keys.has('starts_on')).toBe(true)
  expect(keys.has('ends_on')).toBe(false)
  expect(keys.has('organizer')).toBe(false)
  // сайт — не поле ИИ (вне FILL_FIELDS)
  expect(keys.has('website')).toBe(false)
  // один «Основной этап» без дел — заготовка, а не находка ИИ
  expect(d.stages?.map((s) => s.title)).toEqual([MAIN_STAGE])
  expect(keys.has('stages')).toBe(false)
  // Название + Даты (хватает одного из двух ключей)
  expect(filledCount(keys)).toBe(2)
})

test('ai_filled_keys_count_real_stages_cases_and_registration', () => {
  const d = {
    ...base(), title: 'Хак', format: 'online' as const, registration_closes_at: '2026-11-20',
    stages: [{ title: 'Отбор', is_post_results: false, events: [] }], cases: [{ title: 'Кейс' }],
  }
  const keys = aiFilledKeys(d)
  for (const k of ['format', 'registration_closes_at', 'stages', 'cases'] as const) expect(keys.has(k)).toBe(true)
  expect(keys.has('location')).toBe(false)
  // Название, Регистрация до, Формат и место, Этапы, Кейсы
  expect(filledCount(keys)).toBe(5)
  // «Основной этап», но с делами от ИИ — заполнено
  const withEvents = { ...base(), stages: [{ title: MAIN_STAGE, is_post_results: false, events: [{ title: 'Заявка', kind: 'personal' as const }] }] }
  expect(aiFilledKeys(withEvents).has('stages')).toBe(true)
})

test('fill_value_formats_fields', () => {
  const d = {
    ...base(), starts_on: '2026-12-01', ends_on: '2026-12-03', format: 'hybrid' as const, location: 'Москва',
    registration_closes_at: '2026-11-20T18:00', description: 'Длинное описание',
    stages: [{ title: 'Отбор', is_post_results: false, starts_on: '2026-12-01', ends_on: '2026-12-02', events: [] }],
  }
  expect(fillValue('dates', d)).toEqual({ kind: 'text', text: '1 дек – 3 дек' })
  expect(fillValue('place', d)).toEqual({ kind: 'text', text: 'гибрид · Москва' })
  expect(fillValue('registration', d)).toEqual({ kind: 'text', text: '20 ноя, 18:00' })
  expect(fillValue('description', d)).toEqual({ kind: 'long', text: 'Длинное описание' })
  expect(fillValue('stages', d)).toEqual({ kind: 'list', items: [{ title: 'Отбор', note: '1 дек – 2 дек' }] })
  expect(fillValue('team_size', d)).toBeNull()
  expect(fillValue('stages', base())).toBeNull()
})

test('typing_is_capped', () => {
  expect(typeTicks('абв')).toBe(3)
  expect(typeTicks('x'.repeat(500))).toBe(TYPE_MAX_TICKS)
})
