import { emptyDraft } from './draft'
import { clearDraft, loadDraft, saveDraft } from './proposeDraft'

const KEY = 'hk:propose-draft'
const URL_ = 'https://example.com/hack'

afterEach(() => {
  vi.restoreAllMocks()
})

test('propose_draft_roundtrip', () => {
  const draft = { ...emptyDraft(URL_), title: 'Черновой хак' }
  saveDraft({ url: URL_, draft })
  expect(localStorage.getItem(KEY)).not.toBeNull()
  expect(loadDraft()).toEqual({ url: URL_, draft })
})

test('propose_draft_empty_is_null', () => {
  expect(loadDraft()).toBeNull()
})

test('propose_draft_broken_is_null', () => {
  localStorage.setItem(KEY, '{не json')
  expect(loadDraft()).toBeNull()
  localStorage.setItem(KEY, JSON.stringify({ url: 5, draft: null }))
  expect(loadDraft()).toBeNull()
  localStorage.setItem(KEY, JSON.stringify({ url: URL_, draft: { title: 1 } }))
  expect(loadDraft()).toBeNull()
})

test('propose_draft_clear_removes', () => {
  saveDraft({ url: URL_, draft: emptyDraft(URL_) })
  clearDraft()
  expect(localStorage.getItem(KEY)).toBeNull()
  expect(loadDraft()).toBeNull()
})

test('propose_draft_storage_errors_are_quiet', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError')
  })
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('SecurityError')
  })
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new Error('SecurityError')
  })
  expect(() => saveDraft({ url: URL_, draft: emptyDraft(URL_) })).not.toThrow()
  expect(loadDraft()).toBeNull()
  expect(() => clearDraft()).not.toThrow()
})
