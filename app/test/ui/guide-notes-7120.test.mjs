import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideFor, guideListFor } from '../../ui/lib/mobile/mobile-guides.mjs'
import { GUIDES, GUIDE_KEYS, guideByKey } from '../../ui/lib/settings/guides.mjs'
import { guidePage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { useNarrowSettings } from '../../ui/lib/roster/narrow-settings-view.mjs'
import { AsnGuidePage } from '../../ui/parts/guide-page.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'

function narrow(kind) {
  let v
  const m = mountComponent({
    template: '<asn-guide-page :guides="v.guides" :open="v.guideOpen" @pick="v.pickGuide"></asn-guide-page>',
    components: { AsnGuidePage },
    setup: () => {
      const { reactive } = globalThis.Vue
      const st = reactive({ fourth: { page: guidePage() } })
      const go = page => { st.fourth = { page } }
      v = reactive(useNarrowSettings({ fourth: { open: go, pushLayer: go, back() {} }, st, setSt: reactive({ acctTab: 'devices' }), summary: () => '', apply() {}, wakeDevices() {}, updateWaiting: () => false, phone: kind === 'phone', kind }))
      return { v }
    },
  })
  return { m, v }
}

const seen = async (kind, key) => {
  const { m, v } = narrow(kind)
  try {
    const badges = m.findAll('.m-guide-badge').length
    v.pickGuide(key)
    await m.nextTick()
    return { badges, note: m.find('.asn-status')?.textContent.trim() ?? '', title: m.find('.guide-article h2').textContent }
  } finally { m.unmount() }
}

test('#7120 手機與網頁版打開指引，做不到的地方最上面有這個平台的說明，整件事做不到的篇目帶標籤', async () => {
  for (const kind of ['phone', 'web']) for (const key of GUIDE_KEYS) {
    const got = await seen(kind, key), want = guideFor(key, kind)
    assert.equal(got.title, guideByKey(key).title)
    assert.equal(got.badges, GUIDES.filter(g => g[kind].fit === 'desktop').length)
    if (want.fit === 'phone') assert.equal(got.note, '', `${kind} ${key}`)
    else assert.ok(got.note.includes(want.note) && got.note.length > 10, `${kind} ${key}`)
  }
})

test('#7120 電腦版照舊沒有說明與標籤', async () => {
  for (const key of GUIDE_KEYS) assert.deepEqual(await seen('desktop', key), { badges: 0, note: '', title: guideByKey(key).title })
  assert.ok(guideListFor('desktop').every(g => g.badge === undefined && g.note === undefined))
})

test('#7120 網頁版的說明說得出網頁做不到的事', () => {
  const note = key => guideFor(key, 'web').note
  assert.match(note('me'), /大頭貼.*手機或電腦/)
  assert.match(note('cloud'), /手機或電腦/)
  assert.match(note('groups'), /移出群組/)
  assert.match(note('shot'), /「截圖」鈕.*標註/)
  assert.match(guideFor('shot', 'phone').note, /「截圖」鈕.*標註/)
})

test('#7120 名單頁把平台交給窄版設定，寬版右邊的指引也顯示說明', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /kind: shellKind, phone: isPhone, caps/)
  assert.match(jsSource('ui/pages/list/use-tabs-prefs.mjs'), /guideFor\(ui\.panel\.guide, shellKind\)/)
  assert.match(jsSource('ui/pages/list/list.html'), /<asn-status v-if="k === 'guide' && panelGuideNote" kind="warn" :text="panelGuideNote">/)
})
