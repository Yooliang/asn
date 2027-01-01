import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { setNarrowPhoneCss, NARROW_PHONE_CSS_ID, NARROW_PHONE_PAGE_CSS_ID } from '../../ui/lib/settings/phone-css.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { wideMeOnScreen } from '../../ui/lib/settings/wide-device.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { usePanelDevice } = await import('../../ui/pages/panel/use-panel-device.mjs')
const { ref, reactive } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})
const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#7186 寬版什麼時候算在看「個人」頁：寬版、在聊天區、設定分頁是目前分頁、類別是個人', () => {
  assert.equal(SETTING_CATS.find(c => c.title === '個人').key, 'me')
  const on = { paneOnly: '', view: 'chat', active: 'panel:setting', tabId: 'panel:setting', cat: 'me' }
  assert.equal(wideMeOnScreen(on), true)
  for (const off of [{ paneOnly: 'list' }, { view: 'list' }, { active: 'someone' }, { cat: 'devices' }, { cat: '' }]) assert.equal(wideMeOnScreen({ ...on, ...off }), false, JSON.stringify(off))
})

test('#7186 名單頁：寬版看個人頁也載入手機樣式表本體', () => {
  assert.match(read('pages/list/list.js'), /deviceCss: \(\) => isPhone \|\| wideDeviceShown\.value \|\| wideMeShown\.value,/)
  assert.match(read('pages/list/use-wide-device.mjs'), /const me = computed\(\(\) => wideMeOnScreen\(\{ paneOnly: paneOnly\.value, view: view\.value, active: ui\.active, tabId, cat: catOf\(\) \}\)\)/)
})

test('#7186 獨立設定視窗：看個人頁時載入手機樣式表本體，頁面層級那份不開，換頁就關；指引視窗不開', () => {
  const base = document.createElement('link'), page = document.createElement('link')
  base.id = NARROW_PHONE_CSS_ID; page.id = NARROW_PHONE_PAGE_CSS_ID
  for (const l of [base, page]) { l.rel = 'stylesheet'; l.media = 'not all'; document.head.appendChild(l) }
  const quiet = {
    api: { remoteStatus: async () => { throw new Error('offline') }, remoteRequest: async () => { throw new Error('offline') } },
    visibility: { hidden: () => true, watch: () => {} },
  }
  const rig = (kind, cat) => {
    const key = ref(cat)
    usePanelDevice({ kind, key, devices: ref([]), openChat: () => {}, rel: reactive({ phase: 'ok', entries: [], text: '' }), loadRel: () => {}, ...quiet })
    return key
  }
  try {
    const key = rig('setting', 'look')
    assert.equal(base.media, 'not all')
    key.value = 'me'
    assert.deepEqual([base.media, page.media], ['all', 'not all'])
    key.value = 'notices'
    assert.equal(base.media, 'not all')
    setNarrowPhoneCss(false)
    rig('guide', 'me')
    assert.equal(base.media, 'not all')
  } finally { base.remove(); page.remove() }
})

test('#7186 寬版個人頁整頁跟其他設定頁一樣最寬共用上限（#8612 --set-page-max）並置中，頁名不跟著縮', () => {
  const rule = read('parts/style-chat-media.css').split('\n').filter(l => l.startsWith('.panel-pane > .panel-set:has(> .m-card-av)'))
  assert.equal(rule.length, 1)
  assert.match(rule[0], / > :not\(\.panel-h\)\{/)
  assert.match(rule[0], /max-width:var\(--set-page-max\)/)
  assert.match(rule[0], /align-self:center/)
  assert.match(read('parts/parts.css'), /\.asn-sec\{[^}]*max-width:calc\(var\(--sp-5\) \* 33\)/)
})
