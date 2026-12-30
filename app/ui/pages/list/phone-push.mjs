import { createPushSync, pushSettingView } from '../../lib/mobile/mobile-push.mjs'
import { startForegroundReport } from '../../lib/mobile/foreground-report.mjs'
import { mobilePushApi, mobileStateApi } from '../../lib/core/tauri.mjs'
import { pageNetwork } from '../../shells/page-screen.mjs'

export function createPhonePush({ native, prefs, state, save, api = mobilePushApi, stateApi = mobileStateApi, env, node = '', network = pageNetwork, log = (...args) => console.info('[ASN]', ...args) }) {
  let running = false, reportFailed = false, front = false
  const enabled = () => prefs.value?.push !== false
  const write = patch => {
    const { pushLeft, ...rest } = { ...prefs.value, ...patch }
    prefs.value = pushLeft ? { ...rest, pushLeft } : rest
    save(prefs.value)
  }
  const owed = { get: () => prefs.value?.pushLeft ?? '', set: left => { if (left !== owed.get()) write({ pushLeft: left }) } }
  const refresh = () => { state.value = native?.state() ?? 'unavailable'; state.stuck = push?.offStuck() === true }
  let push = null
  push = native
    ? createPushSync({ native, register: token => api.register(token), unregister: () => api.unregister(), enabled, onChange: refresh, log, node, owed }).start()
    : null
  const tell = fg => {
    const back = fg && !front
    front = fg === true
    void stateApi.foreground(fg).then(
      () => { reportFailed = false },
      e => { if (!reportFailed) log('前景回報沒送出', e); reportFailed = true },
    )
    if (back && running) { push?.sync(); refresh() } else if (front && running) void push?.settleOff()
  }
  refresh()
  startForegroundReport(tell, env)
  if (push) network.onOnline(() => { if (running) void push.settleOff() })
  return {
    pushed: () => push?.registered() === true,
    view: () => pushSettingView(state.value, enabled(), state.stuck === true),
    start: () => { running = true; push?.sync(); refresh() },
    setOn: value => {
      write({ push: value === true, pushLeft: value === true ? '' : node })
      if (value === true) push?.enable()
      else void push?.disable()
    },
    release: async () => {
      await push?.logout()
      return () => { push?.resume(); refresh() }
    },
  }
}
