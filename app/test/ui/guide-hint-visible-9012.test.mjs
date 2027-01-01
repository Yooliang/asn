import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { NewGuideCard } from '../../ui/lib/device/new-computer-guide-view.mjs'
import { GUIDE_VENDORS, guideRows } from '../../ui/lib/device/new-computer-guide.mjs'
import { STATE } from '../../ui/lib/device/device-state.mjs'
import { keepSpot } from '../../ui/lib/roster/keep-spot.mjs'

const page = readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8')
const rows = guideRows({ platform: 'linux', states: { claude: STATE.INSTALLED_LOGGED_OUT, codex: STATE.INSTALLED_LOGGED_OUT, gemini: STATE.NOT_INSTALLED, grok: STATE.INSTALLED_LOGGED_OUT } })
const says = tool => `ASN 開不了這台電腦的終端機。請自己開一個終端機，輸入「${tool} login」登入。`
const SPOT = { claude: 0, codex: 20, grok: 70 }
const settle = m => new Promise(r => setTimeout(r)).then(m.nextTick)

const open = async (hint = null) => {
  let msg, act
  const down = { value: true }
  const List = {
    components: { NewGuideCard }, directives: { keepSpot },
    setup() {
      msg = globalThis.Vue.ref(hint)
      const body = page.match(/^ {4}async function guideAct\(row\) \{[\s\S]*?\n {4}\}/m)[0]
      act = new Function('GUIDE_VENDORS', 'guideMsg', 'agentInstall', 'cliLoginApi', `${body}\nreturn guideAct`)(
        GUIDE_VENDORS, msg, { openTerminal: async () => (down.value ? says('claude') : '') }, { login: async tool => { if (down.value) throw new Error(says(tool)) } },
      )
      return { rows, msg }
    },
    template: '<div class="list" v-keep-spot><div class="buddy"></div><new-guide-card :rows="rows" :hint="msg"></new-guide-card></div>',
  }
  const before = mountComponent({ render: () => null })
  const el = before.window.Element.prototype
  const at = { top: 0 }, moves = []
  el.scrollIntoView = function (how) {
    const key = this.closest('[data-vendor]').dataset.vendor
    assert.equal(this.textContent.trim(), says(key))
    assert.equal(how.block, 'nearest')
    moves.push(key)
    at.top = Math.max(at.top, SPOT[key])
  }
  const m = mountComponent(List)
  const list = m.find('.list')
  Object.defineProperty(list, 'scrollTop', { get: () => at.top, set: v => { at.top = v }, configurable: true })
  list.getBoundingClientRect = () => ({ top: 0, bottom: 388, height: 388 })
  m.find('.buddy').getBoundingClientRect = () => ({ top: 10 - at.top, bottom: 60 - at.top, height: 50 })
  await settle(m)
  return {
    at, moves, down,
    press: async key => { await act({ key, action: 'login' }); await settle(m); return at.top },
    set: async next => { msg.value = next; await settle(m) },
    close: () => { delete el.scrollIntoView; m.unmount(); before.unmount() },
  }
}

test('#9012 按「登入」失敗，說明捲到看得到的地方；已經捲過一點也一樣，不會被名單的定位拉回去', async () => {
  for (const from of [0, 20]) {
    const t = await open()
    t.at.top = from
    assert.equal(await t.press('grok'), SPOT.grok, `從 ${from} 開始`)
    t.at.top = from
    assert.equal(await t.press('grok'), SPOT.grok, `從 ${from} 開始，同一家再失敗一次`)
    assert.deepEqual(t.moves, ['grok', 'grok'])
    t.close()
  }
})

test('#9012 登入開得起來、打開時就有說明、別台安裝沒成功的說明，都不動使用者捲到的位置', async () => {
  const text = says('claude')
  const t = await open({ key: 'claude', kind: 'fail', text })
  t.at.top = 5
  await t.set({ key: 'claude', kind: 'fail', text })
  await t.set(null)
  await t.set({ key: 'claude', text })
  t.down.value = false
  for (const key of ['claude', 'codex', 'grok']) await t.press(key)
  assert.deepEqual(t.moves, [])
  assert.equal(t.at.top, 5)
  t.close()
})
