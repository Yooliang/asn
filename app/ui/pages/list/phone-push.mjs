import { createPushSync, pushSettingView } from '../../lib/mobile/mobile-push.mjs'
import { startForegroundReport } from '../../lib/mobile/foreground-report.mjs'
import { mobilePushApi, mobileStateApi } from '../../lib/core/tauri.mjs'

export function createPhonePush({ native, prefs, state, save, api = mobilePushApi, stateApi = mobileStateApi, env, log = (...args) => console.info('[ASN]', ...args) }) {
  let running = false, reportFailed = false, front = false
  const enabled = () => prefs.value?.push !== false
  const refresh = () => { state.value = native?.state() ?? 'unavailable' }
  const push = native
    ? createPushSync({ native, register: token => api.register(token), unregister: () => api.unregister(), enabled, onChange: refresh, log }).start()
    : null
  const tell = fg => {
    const back = fg && !front
    front = fg === true
    void stateApi.foreground(fg).then(
      () => { reportFailed = false },
      e => { if (!reportFailed) log('前景回報沒送出', e); reportFailed = true },
    )
    if (back && running) { push?.sync(); refresh() }
  }
  refresh()
  startForegroundReport(tell, env)
  return {
    view: () => pushSettingView(state.value, enabled()),
    start: () => { running = true; push?.sync(); refresh() },
    setOn: value => {
      prefs.value = { ...prefs.value, push: value === true }
      save(prefs.value)
      if (value === true) push?.enable()
      else void push?.disable()
    },
    release: async () => {
      await push?.logout()
      return () => { push?.resume(); refresh() }
    },
  }
}
