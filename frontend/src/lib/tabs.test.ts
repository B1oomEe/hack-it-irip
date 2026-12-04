import { activeTab, rememberRoot, resetTabsForTest, rootOf } from './tabs'

test('root_of_maps_detail_routes_to_tabs', () => {
  expect(rootOf('/')).toBe('/')
  expect(rootOf('/hackathons/7')).toBe('/')
  expect(rootOf('/propose')).toBe('/')
  expect(rootOf('/teams')).toBe('/teams')
  expect(rootOf('/teams/3/manage')).toBe('/teams')
  expect(rootOf('/p/5')).toBe('/teams')
  expect(rootOf('/p/5/manage')).toBe('/teams')
  expect(rootOf('/my')).toBe('/my')
  expect(rootOf('/showcase/users/2')).toBe('/showcase')
  expect(rootOf('/admin')).toBe('/admin')
})

test('active_tab_on_root_is_root_itself', () => {
  rememberRoot('/my')
  expect(activeTab('/teams')).toBe('/teams')
})

test('active_tab_on_detail_follows_remembered_root', () => {
  rememberRoot('/my')
  expect(activeTab('/p/5')).toBe('/my')
  // детальный путь не перезаписывает запомненный корень
  rememberRoot('/p/5')
  expect(activeTab('/hackathons/1')).toBe('/my')
})

test('active_tab_falls_back_to_route_map', () => {
  expect(activeTab('/p/5')).toBe('/teams')
  expect(activeTab('/showcase/teams/1')).toBe('/showcase')
})

test('remembered_root_survives_module_reset_via_session_storage', () => {
  rememberRoot('/showcase')
  expect(sessionStorage.getItem('hk:tab')).toBe('/showcase')
  resetTabsForTest()
  sessionStorage.setItem('hk:tab', '/my')
  expect(activeTab('/p/5')).toBe('/my')
})

test('tabs_ignore_broken_storage', () => {
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  try {
    expect(() => rememberRoot('/my')).not.toThrow()
    expect(activeTab('/p/5')).toBe('/my')
    resetTabsForTest()
    expect(activeTab('/p/5')).toBe('/teams')
  } finally {
    get.mockRestore()
    set.mockRestore()
  }
})

test('session_storage_junk_is_ignored', () => {
  sessionStorage.setItem('hk:tab', '/evil')
  expect(activeTab('/p/5')).toBe('/teams')
})
