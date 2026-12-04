import { emptyDraft, hackToDraft, validEventDate, validateDraft } from './draft'

const base = () => ({ ...emptyDraft('https://x.ru/h'), title: 'Хак' })

test('event_date_formats', () => {
  expect(validEventDate('2026-11-10')).toBe(true)
  expect(validEventDate('2026-11-10T09:30')).toBe(true)
  expect(validEventDate('')).toBe(true)
  expect(validEventDate(null)).toBe(true)
  expect(validEventDate('15 ноября')).toBe(false)
  expect(validEventDate('2026-11-10T25:00')).toBe(false)
  expect(validEventDate('2026-13-40')).toBe(false)
})

test('validate_draft_messages', () => {
  expect(validateDraft(base())).toBeNull()
  expect(validateDraft({ ...base(), title: ' ' })).toMatch(/название/)
  const bad = base()
  bad.stages = [{ title: 'Отбор', is_post_results: false, events: [{ title: 'Заявка', kind: 'personal', due_at: '15 ноября' }] }]
  expect(validateDraft(bad)).toMatch(/Некорректная дата ивента «Заявка»: «15 ноября»/)
  const order = base()
  order.stages = [{ title: 'Отбор', is_post_results: false, events: [{ title: 'Заявка', kind: 'personal', opens_at: '2026-11-10', due_at: '2026-11-10T12:00' }] }]
  expect(validateDraft(order)).toMatch(/начало позже дедлайна/) // день без времени = 23:59
  expect(validateDraft({ ...base(), starts_on: '01.11.2026' })).toMatch(/ГГГГ-ММ-ДД/)
})

test('empty_draft_has_main_stage_and_source_site', () => {
  const d = emptyDraft('https://x.ru/h')
  expect(d.website).toBe('https://x.ru/h')
  expect(d.stages?.map((s) => s.title)).toEqual(['Основной этап'])
})

test('hack_to_draft_maps_detail_and_blanks_dates', () => {
  const d = hackToDraft({
    id: 1, status: 'review', submitted_by: 2, title: 'Хак', organizer: 'Орг', description: 'О', location: 'Москва',
    website: 'https://x.ru', registration_url: '', prize: '', team_size: '', format: null, starts_on: null, ends_on: '2026-11-02',
    banner_url: '', tags: ['ии'], links: [], cases: [], stages: [], registration_closes_at: null,
    registration_deadline: null, registration_source: null, my_participations: [],
  })
  expect(d).toMatchObject({ title: 'Хак', organizer: 'Орг', starts_on: '', ends_on: '2026-11-02', tags: ['ии'] })
  expect(d).not.toHaveProperty('id')
  expect(d).not.toHaveProperty('status')
})

test('hack_to_draft_keeps_registration_closes_at', () => {
  const h = {
    id: 1, status: 'pool' as const, submitted_by: 2, title: 'Хак', organizer: '', description: '', location: '',
    website: '', registration_url: '', prize: '', team_size: '', format: null, starts_on: '2026-12-01', ends_on: null,
    banner_url: '', tags: [], links: [], cases: [], stages: [], registration_closes_at: '2026-11-20T18:00',
    registration_deadline: '2026-11-20T18:00:00+03:00', registration_source: 'hack' as const,
    my_participations: [],
  }
  // иначе «Сохранить» суперадмина отправит PUT без поля и сотрёт собственный дедлайн хака
  expect(hackToDraft(h).registration_closes_at).toBe('2026-11-20T18:00')
  expect(hackToDraft({ ...h, registration_closes_at: null }).registration_closes_at).toBe('')
  expect(emptyDraft('https://x.ru/h').registration_closes_at).toBe('')
})

test('validate_draft_checks_registration_until', () => {
  expect(validateDraft({ ...base(), registration_closes_at: '2026-11-20' })).toBeNull()
  expect(validateDraft({ ...base(), registration_closes_at: '2026-11-20T18:00' })).toBeNull()
  expect(validateDraft({ ...base(), registration_closes_at: '20 ноября' })).toMatch(/Некорректная дата конца регистрации: «20 ноября»/)
})
