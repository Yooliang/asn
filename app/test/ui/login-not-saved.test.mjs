// 換憑證時存檔失敗要看得見（#2611）：後台狀態的 login_not_saved 為真時，手機與電腦的視窗頂端各顯示一則提示
// （共用的 AsnNote、橫幅版、附「重新登入」與「知道了」）；為假或沒有這個欄位就什麼都不多出來。兩個殼都用真的標籤掛載。
// 橫幅一次只顯示一條：「需要重新登入」成立時這則藏起來；按「知道了」只在這次啟動期間不再顯示（只放記憶體）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnButton, AsnNote } from '../../ui/lib/core/ui-kit.mjs'
import { LOGIN_NOT_SAVED_ACTION, LOGIN_NOT_SAVED_DISMISS, LOGIN_NOT_SAVED_TEXT, ReloginBar, createReloginWatch } from '../../ui/lib/account/relogin-bar.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const TEXT = '這次登入沒能保存，下次開啟需要重新登入'
// 手機多一個條件：夥伴詢問的入口（pqBar）排在它前面，頂端一次只一條（asn#2439）
const TAG_RE = /<asn-note v-if="reloginBar\.notSavedShow(?: && !pqBar)?"[^>]*>[\s\S]*?<\/asn-note>/

const SHELLS = [
  ['手機', 'ui/pages/m/m.html', 'ui/pages/m/m.js', 'phone', /<relogin-bar variant="phone"[^>]*><\/relogin-bar>\n\s*<asn-note v-if="reloginBar\.notSavedShow && !pqBar"/],
  ['電腦', 'ui/pages/list/list.html', 'ui/pages/list/list.js', 'desk', /<relogin-bar variant="desk"[^>]*><\/relogin-bar>\n\s*<asn-note v-if="reloginBar\.notSavedShow"/],
]

// 兩條橫幅一起掛：relogin-bar 在前、提示在後，跟殼裡的順序一樣
function hostFor(tag, cur, variant, w = null) {
  const out = { goLogin: 0 }
  const Host = {
    components: { AsnNote, AsnButton, ReloginBar },
    setup() {
      const { reactive } = globalThis.Vue
      out.w = w ?? createReloginWatch({ status: async () => cur, canSkipLogin: () => true, reactive })
      return {
        reloginBar: out.w.st, pqBar: null, LOGIN_NOT_SAVED_TEXT, LOGIN_NOT_SAVED_ACTION, LOGIN_NOT_SAVED_DISMISS,
        goLogin: () => { out.goLogin++ }, dismissNotSaved: out.w.dismissNotSaved, dismissReloginBar: out.w.dismiss,
      }
    },
    template: `<div><relogin-bar variant="${variant}" :show="reloginBar.show" @login="goLogin" @dismiss="dismissReloginBar"></relogin-bar>${tag}</div>`,
  }
  return { Host, out }
}

test('提示的文字固定', () => {
  assert.equal(LOGIN_NOT_SAVED_TEXT, TEXT)
  assert.equal(LOGIN_NOT_SAVED_ACTION, '重新登入')
  assert.equal(LOGIN_NOT_SAVED_DISMISS, '知道了')
})

for (const [name, html, js, variant, placement] of SHELLS) {
  const getTag = () => {
    const tag = read(html).match(TAG_RE)?.[0]
    assert.ok(tag, `${html} 找不到提示標籤`)
    for (const a of ['kind="warn"', ' banner', '#action', '@click="goLogin"', '@click="dismissNotSaved"']) assert.ok(tag.includes(a), `標籤缺 ${a}`)
    return tag
  }

  test(`${name}殼：旗標為真就顯示（橫幅、警告、附重新登入與知道了）；為假或沒有欄位就不顯示`, { timeout: 10000 }, async () => {
    const cur = { signed_in: true, login_not_saved: true }
    const { Host, out } = hostFor(getTag(), cur, variant)
    const m = mountComponent(Host)
    try {
      assert.equal(!!m.find('.asn-note'), false, '還沒查狀態：不顯示')
      await out.w.refresh(); await m.nextTick()
      const note = m.find('.asn-note')
      assert.ok(note, '旗標為真：顯示')
      assert.ok(note.className.includes('asn-note-warn') && note.className.includes('asn-note-banner'))
      assert.equal(m.find('.asn-note-text').textContent, TEXT, '文字完全符合')
      assert.equal(m.findAll('.asn-note-action button').map(b => b.textContent.trim()).join(), '重新登入,知道了')
      await m.trigger(m.findAll('.asn-note-action button')[0], 'click')
      assert.equal(out.goLogin, 1, '按重新登入走原本的登入流程')
      cur.login_not_saved = false
      await out.w.refresh(); await m.nextTick()
      assert.equal(!!m.find('.asn-note'), false, '旗標變假：收起來')
      delete cur.login_not_saved
      await out.w.refresh(); await m.nextTick()
      assert.equal(!!m.find('.asn-note'), false, '沒有這個欄位：不顯示')
    } finally { m.unmount() }
  })

  test(`${name}殼：「需要重新登入」和「這次登入沒能保存」同時成立時只顯示一條（重新登入那條）`, { timeout: 10000 }, async () => {
    const cur = { signed_in: false, login_not_saved: true }
    const { Host, out } = hostFor(getTag(), cur, variant)
    const m = mountComponent(Host)
    try {
      await out.w.refresh(); await m.nextTick()
      assert.ok(m.find('.relogin-bar'), '重新登入那條在')
      assert.equal(!!m.find('.asn-note'), false, '提示藏起來')
      assert.equal(m.findAll('.relogin-bar, .asn-note').length, 1, '一次只有一條')
      cur.signed_in = true   // 重新登入成功、但這次沒存下來：換成提示那條
      await out.w.refresh(); await m.nextTick()
      assert.equal(!!m.find('.relogin-bar'), false)
      assert.ok(m.find('.asn-note'), '重新登入條消失後才輪到提示')
      assert.equal(m.findAll('.relogin-bar, .asn-note').length, 1)
    } finally { m.unmount() }
  })

  test(`${name}殼：按「知道了」關掉，同一次啟動不再出現；重新掛載（重開 App）狀態還在就再出現`, { timeout: 10000 }, async () => {
    const cur = { signed_in: true, login_not_saved: true }
    const first = hostFor(getTag(), cur, variant)
    const m1 = mountComponent(first.Host)
    try {
      await first.out.w.refresh(); await m1.nextTick()
      const btns = m1.findAll('.asn-note-action button')
      assert.equal(btns[1].textContent.trim(), '知道了')
      await m1.trigger(btns[1], 'click')
      assert.equal(!!m1.find('.asn-note'), false, '關掉了')
      await first.out.w.refresh(); await m1.nextTick()
      assert.equal(!!m1.find('.asn-note'), false, '同一次啟動再查狀態也不再出現')
    } finally { m1.unmount() }
    const second = hostFor(getTag(), cur, variant)
    const m2 = mountComponent(second.Host)
    try {
      await second.out.w.refresh(); await m2.nextTick()
      assert.ok(m2.find('.asn-note'), '重新啟動：狀態還在，再出現')
    } finally { m2.unmount() }
  })

  test(`${name}殼：提示接在「需要重新登入」那條的正下方、字從共用常數來、AsnNote 與 AsnButton 有註冊`, () => {
    const h = read(html), s = read(js)
    assert.match(h, placement, '放在原本重新登入提醒條的旁邊（位置 C）')
    assert.match(s, /import \{[^}]*\bLOGIN_NOT_SAVED_TEXT\b[^}]*\} from '\.\.\/\.\.\/lib\/account\/relogin-bar\.mjs'/)
    assert.match(s, /reloginBar, LOGIN_NOT_SAVED_TEXT, LOGIN_NOT_SAVED_ACTION, LOGIN_NOT_SAVED_DISMISS, dismissNotSaved,/, '殼把字和動作交給畫面')
    if (name === '電腦') {
      assert.match(s, /app\.component\('AsnNote', AsnNote\)/)
      assert.match(s, /app\.component\('asn-button', AsnButton\)/)
    } else assert.match(s, /for \(const \[name, comp\] of Object\.entries\(UI_KIT\)\) app\.component\(name, comp\)/)
  })
}
