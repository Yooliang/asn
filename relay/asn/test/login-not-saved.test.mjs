// 換憑證時存檔失敗要看得見（#2611）：後台狀態的 login_not_saved 為真時，手機與電腦的視窗頂端各顯示一則提示
// （共用的 AsnNote、橫幅版、附「重新登入」）；為假或沒有這個欄位就什麼都不多出來。兩個殼都用真的標籤掛載。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from './helpers/render.mjs'
import { AsnNote } from '../ui/lib/ui-kit.mjs'
import { LOGIN_NOT_SAVED_TEXT, createReloginWatch } from '../ui/lib/relogin-bar.mjs'

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const TEXT = '這次登入沒能保存，下次開啟需要重新登入'
const TAG_RE = /<asn-note v-if="reloginBar\.notSaved"[^>]*>[^<]*<\/asn-note>/

const SHELLS = [
  ['手機', 'ui/m.html', 'ui/m.js', /<relogin-bar variant="phone"[^>]*><\/relogin-bar>\n\s*<asn-note v-if="reloginBar\.notSaved"/],
  ['電腦', 'ui/list.html', 'ui/list.js', /<relogin-bar variant="desk"[^>]*><\/relogin-bar>\n\s*<asn-note v-if="reloginBar\.notSaved"/],
]

function hostFor(tag, cur) {
  const out = { goLogin: 0 }
  const Host = {
    components: { AsnNote },
    setup() {
      const { reactive } = globalThis.Vue
      const w = createReloginWatch({ status: async () => cur, canSkipLogin: () => true, reactive })
      out.w = w
      return { reloginBar: w.st, LOGIN_NOT_SAVED_TEXT, goLogin: () => { out.goLogin++ } }
    },
    template: `<div>${tag}</div>`,
  }
  return { Host, out }
}

test('提示的文字固定', () => {
  assert.equal(LOGIN_NOT_SAVED_TEXT, TEXT)
})

for (const [name, html, js, placement] of SHELLS) {
  test(`${name}殼：旗標為真就顯示（橫幅、警告、附重新登入）；為假或沒有欄位就不顯示`, async () => {
    const tag = read(html).match(TAG_RE)?.[0]
    assert.ok(tag, `${html} 找不到提示標籤`)
    for (const a of ['kind="warn"', ' banner', 'action-label="重新登入"', '@action="goLogin"']) assert.ok(tag.includes(a), `標籤缺 ${a}`)
    const cur = { signed_in: true, login_not_saved: true }
    const { Host, out } = hostFor(tag, cur)
    const m = mountComponent(Host)
    try {
      assert.equal(m.find('.asn-note'), null, '還沒查狀態：不顯示')
      await out.w.refresh(); await m.nextTick()
      const note = m.find('.asn-note')
      assert.ok(note, '旗標為真：顯示')
      assert.ok(note.className.includes('asn-note-warn') && note.className.includes('asn-note-banner'))
      assert.equal(m.find('.asn-note-text').textContent, TEXT, '文字完全符合')
      assert.equal(m.findAll('.asn-note-action button').map(b => b.textContent.trim()).join(), '重新登入')
      await m.trigger(m.find('.asn-note-action button'), 'click')
      assert.equal(out.goLogin, 1, '按重新登入走原本的登入流程')
      cur.login_not_saved = false
      await out.w.refresh(); await m.nextTick()
      assert.equal(m.find('.asn-note'), null, '旗標變假：收起來')
      delete cur.login_not_saved
      await out.w.refresh(); await m.nextTick()
      assert.equal(m.find('.asn-note'), null, '沒有這個欄位（舊版）：不顯示')
    } finally { m.unmount() }
  })

  test(`${name}殼：提示接在「需要重新登入」那條的正下方、字從共用常數來、AsnNote 有註冊`, () => {
    const h = read(html), s = read(js)
    assert.match(h, placement, '放在原本重新登入提醒條的旁邊（位置 C）')
    assert.match(s, /import \{[^}]*\bLOGIN_NOT_SAVED_TEXT\b[^}]*\} from '\.\/lib\/relogin-bar\.mjs'/)
    assert.match(s, /reloginBar, LOGIN_NOT_SAVED_TEXT,/, '殼把字交給畫面')
    if (name === '電腦') assert.match(s, /app\.component\('AsnNote', AsnNote\)/)
    else assert.match(s, /for \(const \[name, comp\] of Object\.entries\(UI_KIT\)\) app\.component\(name, comp\)/)
  })
}
