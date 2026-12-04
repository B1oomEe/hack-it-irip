import { SEARCH_MIN, matches, norm } from './search'

test('search_matches_yo_and_case', () => expect(matches('ЁЖ', 'ежик')).toBe(true))

test('search_norm_lowercases_yo_and_collapses_spaces', () => {
  expect(norm('  Ёлка   Новогодняя ')).toBe('елка новогодняя')
})

test('search_empty_query_matches_everything', () => {
  expect(matches('', 'что угодно')).toBe(true)
  expect(matches('   ', null)).toBe(true)
})

test('search_looks_in_any_field_and_skips_missing', () => {
  expect(matches('волки', null, undefined, 'Байтовые волки')).toBe(true)
  expect(matches('волки', null, 'Код')).toBe(false)
})

test('search_every_word_must_be_found_across_fields', () => {
  expect(matches('волки 2026', 'Байтовые волки', 'Хакатон 2026')).toBe(true)
  expect(matches('волки 2027', 'Байтовые волки', 'Хакатон 2026')).toBe(false)
})

test('search_at_sign_matches_username', () => {
  expect(matches('@ivan', 'Иван', 'ivan')).toBe(true)
})

test('search_threshold_is_eight', () => expect(SEARCH_MIN).toBe(8))
