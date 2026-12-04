import { vi } from 'vitest'
import { initViewport } from './viewport'

const { vp, lp } = vi.hoisted(() => ({
  vp: {
    mountable: true,
    fullscreenable: true,
    fullscreen: false,
    mount: vi.fn(async () => {}),
    bind: vi.fn(),
    expand: vi.fn(),
    request: vi.fn(async () => {}),
  },
  lp: { platform: 'ios' as string, throws: false },
}))
vi.mock('@telegram-apps/sdk-react', () => ({
  retrieveLaunchParams: () => {
    if (lp.throws) throw new Error('вне Telegram')
    return { tgWebAppPlatform: lp.platform }
  },
  viewport: {
    mount: Object.assign(vp.mount, { isAvailable: () => vp.mountable }),
    bindCssVars: { ifAvailable: vp.bind },
    expand: { ifAvailable: vp.expand },
    isFullscreen: () => vp.fullscreen,
    requestFullscreen: Object.assign(vp.request, { isAvailable: () => vp.fullscreenable }),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(vp, { mountable: true, fullscreenable: true, fullscreen: false })
  vp.request.mockImplementation(async () => {})
  Object.assign(lp, { platform: 'ios', throws: false })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

test.each(['ios', 'android', 'android_x'])('phone_%s_goes_fullscreen', async (platform) => {
  lp.platform = platform
  await initViewport()
  expect(vp.mount).toHaveBeenCalled()
  expect(vp.bind).toHaveBeenCalled()
  expect(vp.request).toHaveBeenCalledOnce()
  expect(vp.expand).not.toHaveBeenCalled()
})

test.each(['tdesktop', 'macos', 'weba', 'unknown'])('desktop_%s_only_expands', async (platform) => {
  lp.platform = platform
  await initViewport()
  expect(vp.request).not.toHaveBeenCalled()
  expect(vp.expand).toHaveBeenCalledOnce()
})

test('already_fullscreen_not_requested_again', async () => {
  vp.fullscreen = true
  await initViewport()
  expect(vp.request).not.toHaveBeenCalled()
  expect(vp.expand).not.toHaveBeenCalled()
})

test('old_client_without_fullscreen_expands', async () => {
  vp.fullscreenable = false
  await initViewport()
  expect(vp.request).not.toHaveBeenCalled()
  expect(vp.expand).toHaveBeenCalledOnce()
})

test('refused_fullscreen_falls_back_to_expand', async () => {
  vp.request.mockRejectedValue(new Error('UNSUPPORTED'))
  await initViewport()
  expect(vp.expand).toHaveBeenCalledOnce()
})

test('no_launch_params_treated_as_desktop', async () => {
  lp.throws = true
  await initViewport()
  expect(vp.request).not.toHaveBeenCalled()
  expect(vp.expand).toHaveBeenCalledOnce()
})

test('outside_telegram_is_noop', async () => {
  vp.mountable = false
  await initViewport()
  expect(vp.mount).not.toHaveBeenCalled()
  expect(vp.bind).not.toHaveBeenCalled()
  expect(vp.expand).not.toHaveBeenCalled()
})
