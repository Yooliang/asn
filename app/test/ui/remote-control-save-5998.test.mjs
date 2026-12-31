import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const realSetInterval = globalThis.setInterval
const realSetTimeout = globalThis.setTimeout
globalThis.setInterval = (fn, ms) => { const t = realSetInterval(fn, ms); t.unref?.(); return t }
globalThis.setTimeout = (fn, ms, ...a) => { const t = realSetTimeout(fn, ms, ...a); t.unref?.(); return t }
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Text', 'Comment', 'DocumentFragment', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
const sent = []
let saveFails = false
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      if (cmd === 'startup_info') return { node: 'self', version: 'test' }
      if (cmd !== 'auth_account_security_set') return null
      sent.push(args)
      if (saveFails) throw new Error('後台沒回')
      return { security: { [args.key]: args.on } }
    },
  },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const { remoteControlMsg, launchPrefs, setRemoteControl } = await import('../../ui/pages/list/launch-state.mjs')

test('#5998 遠端控制：存成功才把畫面改成新值；存失敗畫面留原值、寫沒有存成功，不能看起來像存好了', async () => {
  launchPrefs.claudeRemoteControl = false
  await setRemoteControl(true)
  assert.deepEqual(sent.at(-1), { key: 'remote_control', on: true })
  assert.equal(launchPrefs.claudeRemoteControl, true)
  assert.equal(remoteControlMsg.value, '')
  saveFails = true
  await setRemoteControl(false)
  assert.deepEqual(sent.at(-1), { key: 'remote_control', on: false })
  assert.equal(launchPrefs.claudeRemoteControl, true, '沒存成就不改')
  assert.match(remoteControlMsg.value, /沒有存成功/)
  saveFails = false
  await setRemoteControl(false)
  assert.equal(launchPrefs.claudeRemoteControl, false)
  assert.equal(remoteControlMsg.value, '', '下次存好就把錯誤字拿掉')
})

test('#5998 還沒從帳號讀到安全性設定：設定頁照實寫出來，這句不存進啟動設定檔', async () => {
  const { normalizeLaunchPrefs, launchPrefsToSave } = await import('../../ui/lib/launch/launch-prefs.mjs')
  const p = normalizeLaunchPrefs({ claudeRemoteControl: false, accountSecurityPending: '還沒從帳號讀到安全性設定' })
  assert.equal(p.accountSecurityPending, '還沒從帳號讀到安全性設定')
  assert.equal(normalizeLaunchPrefs({ accountSecurityPending: null }).accountSecurityPending, '')
  assert.equal('accountSecurityPending' in launchPrefsToSave(p), false)
  const panel = fs.readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8')
  assert.equal(panel.split('<small v-if="st.launch?.accountSecurityPending" role="status">').length - 1, 2, '電腦版與手機版的遠端控制列都寫')
})
