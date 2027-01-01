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
const { AsnButton, AsnNote, AsnStatus } = await import('../../ui/lib/core/ui-kit.mjs')
const { launchVendorCards } = await import('../../ui/lib/mobile/mobile-launch.mjs')
const { MODEL_CATALOG } = await import('../../ui/lib/launch/model-catalog.mjs')
const { STAND_IN_VENDORS } = await import('../../ui/lib/launch/pi-models.mjs')
const { t } = await import('../../ui/lib/i18n/t.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const from = html.indexOf('<asn-choice-group label="模型">')
const STEP = html.slice(from, html.indexOf('</div>\n      <div v-show="!partnerDlg.progress &amp;&amp; partnerDlg.step === 3"', from))
const XAI = { provider: 'xai', model: 'grok-4.7' }
const KEY = { provider: 'google', model: 'gemini-3.8-flash' }
const label = id => MODEL_CATALOG.find(m => m.id === id).label

async function pickAndRead(id, then = async () => {}) {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const app = Vue.createApp({
    components: { AsnChoiceGroup, AsnChoiceCard, AsnButton, AsnNote, AsnStatus },
    setup: () => ({ ...dlg, PI_REMOTE_VERSION_NOTE: '' }),
    template: STEP,
  })
  app.mount(box)
  try {
    await Vue.nextTick()
    const card = [...box.querySelectorAll('.asn-choice')].find(el => el.querySelector('.asn-choice-lb')?.textContent === label(id))
    card.click()
    await Vue.nextTick()
    const read = { tag: card.querySelector('.asn-choice-tag')?.textContent ?? '', why: card.querySelector('.asn-why')?.textContent ?? '', picked: dlg.partnerDlg.vendor === id, text: box.textContent }
    await then(box)
    return read
  } finally { app.unmount(); box.remove() }
}

async function on(node, setup, run) {
  setup()
  Object.assign(dlg.partnerDlg, { open: true, step: 2, node, deviceLabel: '書房電腦' })
  await Vue.nextTick()
  try { await run() } finally {
    dlg.vendorLogin.back()
    Object.assign(dlg.partnerDlg, { open: false, step: 1, node: '', vendor: '', profile: 'claude' })
    Object.assign(dlg.piInfo, { models: [], providers: {}, auth: {}, done: false })
    cliTools.value = {}
    remoteLaunchers.value = {}
    await Vue.nextTick()
  }
}
const HERE = { claude: { binary_found: true }, muse: { binary_found: false } }
const TAKES = { launch_model: true, launch_model_vendors: ['claude', 'gemini', 'muse'] }
const WAYS = { gemini: 'Google AI Ultra plan（有訂閱）或 Google（用金鑰）', muse: 'Meta（用帳號登入算訂閱，用金鑰另外計費）' }
const local = pi => () => {
  cliTools.value = { ...HERE, pi: { binary_found: true } }
  Object.assign(dlg.piInfo, { at: Date.now(), done: true, ...pi })
}
const remote = extra => () => { remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'pi' }], cwd_allow: ['D:/work'], ...TAKES, ...extra } } }

test('#1918 沒裝自己的程式、pi 也沒登入：寫尚未登入；按去登入，步驟寫 pi 裡真的有的那兩個名字', async () => {
  for (const id of STAND_IN_VENDORS) for (const [node, setup] of [
    ['self', local({ models: [], providers: { google: 'not_ready', 'google-ai-ultra': 'not_ready', meta: 'not_ready' } })],
    ['self', local({ models: [XAI], providers: { xai: 'ready' } })],
    ['desk2', remote({ pi_models: [XAI] })],
  ]) {
    await on(node, setup, async () => {
      const r = await pickAndRead(id, async () => {
        dlg.startVendorLogin(dlg.dlgVendors.value.find(m => m.id === id))
        const steps = dlg.vendorLogin.state.steps.join(' ')
        assert.ok(steps.includes(`/login，選 ${WAYS[id]} 登入`), `${steps} ${id} ${node}`)
        assert.equal(dlg.vendorLogin.state.tool, node === 'self' ? 'pi' : '')
      })
      assert.deepEqual([r.tag, r.picked], ['尚未登入', false], `${id} ${node}`)
    })
  }
})

test('#1918 替別台開、那台 pi 的清單整份查不到：變灰，原因先寫去登入 pi，再寫去打開設定', async () => {
  for (const id of STAND_IN_VENDORS) await on('desk2', remote({}), async () => {
    const r = await pickAndRead(id)
    assert.deepEqual([r.tag, r.picked, r.why], ['', false, t('launch.pi_no_list')], id)
    assert.match(r.why, /pi 還沒登入.*\/login.*設定打開/)
  })
})

test('#1918 pi 有這一家：能選，選了看得到是用訂閱還是金鑰', async () => {
  for (const [models, note] of [[[KEY], 'pi.gemini_key'], [[KEY, { ...KEY, provider: 'google-ai-ultra' }], 'pi.gemini_plan']]) {
    await on('self', local({ models, providers: {} }), async () => {
      const r = await pickAndRead('gemini')
      assert.equal(r.picked, true)
      assert.ok(r.text.includes(t(note)), note)
    })
  }
})

test('#9234 Muse 在 pi 登入好：自己認出來，開之前看得到是訂閱還是另外計費的金鑰', async () => {
  const shell = globalThis.__TAURI__.core
  const before = shell.invoke
  try {
    for (const [auth, note] of [['oauth', 'pi.muse_plan'], ['api_key', 'pi.muse_key']]) {
      await on('self', local({ models: [], providers: { meta: 'not_ready' } }), async () => {
        shell.invoke = async cmd => ({ pi_models: [{ provider: 'meta', model: 'muse-spark-1.2' }], pi_providers: [{ provider: 'meta', state: 'ready', auth }] })[cmd] ?? null
        await dlg.startVendorLogin(dlg.dlgVendors.value.find(m => m.id === 'muse'))
        await dlg.vendorLogin.recheck()
        await Vue.nextTick()
        const r = await pickAndRead('muse')
        assert.deepEqual([r.picked, r.text.includes(t(note))], [true, true], auth)
      })
    }
  } finally { shell.invoke = before }
})

test('#1918 沒裝 pi、pi 太舊沒有這一家、這台還沒查到 pi：照舊寫尚未安裝，不說成沒登入', async () => {
  const OLD = { google: 'provider_not_found', 'google-ai-ultra': 'provider_not_found', meta: 'provider_not_found' }
  for (const id of STAND_IN_VENDORS) for (const [node, setup] of [
    ['self', () => { local({ models: [], providers: { google: 'not_ready', meta: 'not_ready' } })(); cliTools.value = HERE }],
    ['self', local({ models: [XAI], providers: OLD })],
    ['self', local({ models: [], providers: {}, done: false })],
    ['desk2', () => { remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/work'], ...TAKES } } }],
  ]) {
    await on(node, setup, async () => {
      const r = await pickAndRead(id)
      assert.deepEqual([r.picked, r.tag], [false, '尚未安裝'], id)
    })
  }
})

test('#1918 不能馬上用的排在能用的後面，預設不會選到它', () => {
  for (const extra of [{ pi_models: [XAI] }, {}]) {
    const cards = launchVendorCards({ profiles: [{ id: 'grok' }, { id: 'pi' }], cwd_allow: ['D:/work'], ...extra })
    assert.equal(cards.find(c => !c.disabled).id, 'grok')
  }
})
