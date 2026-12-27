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
globalThis.__TAURI__ = {
  core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : null) },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { cliTools, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')
const { AsnChoiceCard, AsnChoiceGroup } = await import('../../ui/parts/choice-card.mjs')
const { AsnStatus } = await import('../../ui/lib/core/ui-kit.mjs')
const { launchVendorCards } = await import('../../ui/lib/mobile/mobile-launch.mjs')
const { MODEL_CATALOG } = await import('../../ui/lib/launch/model-catalog.mjs')
const { STAND_IN_VENDORS } = await import('../../ui/lib/launch/pi-models.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a > 0 && b > a, from); return html.slice(a, b + to.length) }
const STEP = cut('<asn-choice-group label="模型">', '</asn-choice-group>') + cut('<asn-status kind="warn" v-if="dlgPiPick &amp;&amp; dlgRemote"', ':text="dlgAuto.why"></asn-status>').replaceAll('&amp;', '&')
const XAI = { provider: 'xai', model: 'grok-4.7' }
const label = id => MODEL_CATALOG.find(m => m.id === id).label

async function pickAndRead(id) {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const app = Vue.createApp({
    components: { 'asn-choice-group': AsnChoiceGroup, 'asn-choice-card': AsnChoiceCard, 'asn-status': AsnStatus },
    setup: () => ({ ...dlg, PI_REMOTE_VERSION_NOTE: '' }),
    template: STEP,
  })
  app.mount(box)
  try {
    await Vue.nextTick()
    const card = [...box.querySelectorAll('.asn-choice')].find(el => el.querySelector('.asn-choice-lb')?.textContent === label(id))
    const tag = card.querySelector('.asn-choice-tag')?.textContent ?? ''
    card.click()
    await Vue.nextTick()
    return { tag, picked: dlg.partnerDlg.vendor === id, can: dlg.partnerCanRun.value, text: box.textContent }
  } finally { app.unmount(); box.remove() }
}

async function on(node, setup, run) {
  setup()
  dlg.partnerDlg.node = node
  try { await run() } finally {
    Object.assign(dlg.partnerDlg, { node: '', vendor: '', profile: 'claude' })
    Object.assign(dlg.piInfo, { models: [], providers: {}, done: false })
    cliTools.value = {}
    remoteLaunchers.value = {}
  }
}
const local = pi => () => {
  cliTools.value = { claude: { binary_found: true }, pi: { binary_found: true } }
  Object.assign(dlg.piInfo, { at: Date.now(), done: true, ...pi })
}
const remote = extra => () => { remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'pi' }], cwd_allow: ['D:/work'], ...extra } } }

test('#1917 這台沒裝自己的程式、pi 也沒登入：卡片寫尚未登入，點下去看得到先打 /login', async () => {
  for (const id of STAND_IN_VENDORS) for (const pi of [{ models: [], providers: { google: 'not_ready', 'google-ai-ultra': 'not_ready', meta: 'not_ready' } }, { models: [XAI], providers: { xai: 'ready' } }]) {
    await on('self', local(pi), async () => {
      const r = await pickAndRead(id)
      assert.deepEqual([r.tag, r.picked, r.can], ['尚未登入', true, false], id)
      assert.match(r.text, /pi 還沒登入.*\/login/, id)
    })
  }
})

test('#1917 替別台開：那台的 pi 有清單但沒有這一家，或整份清單查不到，都看得到先打 /login', async () => {
  for (const id of STAND_IN_VENDORS) for (const [extra, tag] of [[{ pi_models: [XAI] }, '尚未登入'], [{}, '查不到 pi']]) {
    await on('desk2', remote(extra), async () => {
      const r = await pickAndRead(id)
      assert.deepEqual([r.tag, r.picked, r.can], [tag, true, false], id)
      assert.match(r.text, /pi 還沒登入.*\/login/, id)
    })
  }
})

test('#1917 沒裝 pi、pi 太舊沒有這一家、這台還沒查到 pi：照舊寫尚未安裝，不說成沒登入', async () => {
  const OLD = { google: 'provider_not_found', 'google-ai-ultra': 'provider_not_found', meta: 'provider_not_found' }
  for (const id of STAND_IN_VENDORS) for (const [node, setup] of [
    ['self', () => { local({ models: [], providers: { google: 'not_ready', meta: 'not_ready' } })(); cliTools.value = { claude: { binary_found: true } } }],
    ['self', local({ models: [XAI], providers: OLD })],
    ['self', local({ models: [], providers: {}, done: false })],
    ['desk2', () => { remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/work'] } } }],
  ]) {
    await on(node, setup, async () => {
      const r = await pickAndRead(id)
      assert.equal(r.picked, false, id)
      assert.ok(!['尚未登入', '查不到 pi'].includes(r.tag), `${id} ${r.tag}`)
    })
  }
})

test('#1917 不能馬上用的排在能用的後面，預設不會選到它', () => {
  for (const extra of [{ pi_models: [XAI] }, {}]) {
    const cards = launchVendorCards({ profiles: [{ id: 'grok' }, { id: 'pi' }], cwd_allow: ['D:/work'], ...extra })
    assert.equal(cards.find(c => !c.disabled).id, 'grok')
  }
})
