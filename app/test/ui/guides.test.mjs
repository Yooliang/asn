import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CONTEXT_SHOW_PCT, CONTEXT_WARN_PCT } from '../../ui/lib/account/context-usage.mjs'
import { groupMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { NAME_MAX } from '../../ui/lib/device/device-known.mjs'
import { PARTNER_NAME_MAX } from '../../ui/lib/partner/partner-name.mjs'
import { FILE_MAX_BYTES, PHOTO_PICK_MAX, PICK_MULTI_MAX } from '../../ui/lib/photo/photo.mjs'
import { GUIDES, GUIDE_GROUPS, GUIDE_KEYS, guideByKey, numbered } from '../../ui/lib/settings/guides.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { PIN_DIGITS } from '../../ui/lib/web/web-pin.mjs'

const text = k => guideByKey(k).blocks.map(b => b.t).join('\n')

test('指引清單：每篇有標題、副標、適用標示與內容；篇目分組、鍵與標題不重複', () => {
  assert.deepEqual(GUIDE_GROUPS.map(g => g.title), ['開始使用', '夥伴', '對話', '群組', '帳號與設備', '設定', '遇到問題'])
  assert.ok(GUIDES.length >= 34, `只有 ${GUIDES.length} 篇`)
  assert.equal(new Set(GUIDE_KEYS).size, GUIDES.length)
  assert.equal(new Set(GUIDES.map(g => g.title)).size, GUIDES.length)
  for (const g of GUIDES) {
    assert.ok(g.title && g.sub && g.words, g.key)
    assert.ok(GUIDE_GROUPS.some(s => s.key === g.group), g.key)
    assert.ok(g.blocks.length >= 8, `${g.key} 內容太少`)
    assert.equal(g.blocks[0].k, 'p', `${g.key} 第一段要先說這是什麼`)
    for (const kind of ['phone', 'web']) {
      assert.ok(['phone', 'part', 'desktop'].includes(g[kind].fit), `${g.key} ${kind}`)
      assert.equal(Boolean(g[kind].note), g[kind].fit !== 'phone', `${g.key} ${kind}：不能整篇照做的要寫明哪裡不一樣`)
    }
    for (const b of g.blocks) { assert.ok(['h', 'p', 'li', 'pt', 'code', 'note'].includes(b.k), `${g.key} 區塊種類 ${b.k}`); assert.ok(typeof b.t === 'string' && b.t.trim(), `${g.key} 有空區塊`) }
  }
  assert.equal(guideByKey('nope'), null)
})

test('#8585 設定裡的每一頁，指引都提得到那一頁的名字', () => {
  const all = GUIDES.flatMap(g => g.blocks).map(b => b.t).join('\n')
  assert.deepEqual(SETTING_CATS.map(c => c.title).filter(t => !all.includes(`「${t}」`)), [])
})

test('#8585 內文用〈〉指到的篇名都真的有那一篇，而且不是指到自己', () => {
  const titles = new Set(GUIDES.map(g => g.title))
  let seen = 0
  for (const g of GUIDES) for (const t of [g.phone.note ?? '', g.web.note ?? '', ...g.blocks.map(b => b.t)]) for (const [, to] of t.matchAll(/〈([^〉]+)〉/g)) {
    seen++
    assert.ok(titles.has(to), `${g.key} 指到不存在的〈${to}〉`)
    assert.notEqual(to, g.title, g.key)
  }
  assert.ok(seen > 40)
})

test('#8585 內文寫的數字跟程式裡的一樣', () => {
  const mb = n => `${n / 1024 / 1024} MB`
  assert.match(text('media'), new RegExp(`原檔 ${mb(PHOTO_PICK_MAX)} 以內`))
  assert.match(text('media'), new RegExp(`每個 ${mb(FILE_MAX_BYTES)} 以內`))
  assert.match(text('media'), new RegExp(`一次最多 ${PICK_MULTI_MAX} 個`))
  assert.match(text('me'), new RegExp(`1 到 ${NAME_MAX} 個字`))
  assert.match(text('launch'), new RegExp(`最多 ${PARTNER_NAME_MAX} 字`))
  assert.match(text('handover'), new RegExp(`用到 ${CONTEXT_SHOW_PCT}% 以上.*到 ${CONTEXT_WARN_PCT}% 會變紅`))
  assert.match(text('usage'), new RegExp(`滿 ${CONTEXT_SHOW_PCT}% 變黃，滿 ${CONTEXT_WARN_PCT}% 變紅`))
  assert.match(text('web'), new RegExp(`設一組 ${PIN_DIGITS} 位數字`))
})

test('指引內容的出處：雲端代理的指令跟代理端的程式、官網技能一致，不指向已刪除的舊腳本', () => {
  const skill = fs.readFileSync(new URL('../../../site_official/public/skill/asn-cloud-agent.md', import.meta.url), 'utf8')
  const cmds = guideByKey('cloud').blocks.filter(b => b.k === 'code').map(b => b.t.split(' '))
  assert.ok(cmds.length >= 5, '雲端指引的指令太少，檢查規則可能失效')
  for (const [node, file, ...args] of cmds) {
    assert.equal(node, 'node')
    assert.ok(fs.existsSync(new URL(`../../../plugins/cloud-agent/node/${file}`, import.meta.url)), `雲端代理範本沒有 ${file}`)
    for (const flag of args.filter(a => a.startsWith('--'))) assert.ok(skill.includes(flag), `官網技能沒有 ${file} 的參數 ${flag}`)
  }
  const all = JSON.stringify(GUIDES)
  assert.ok(!/relay\/(machine|cloud-agent)|boot\.example|邀請碼.*Node\.js 22|解除安裝\.cmd/.test(all), '不指向已刪除的舊腳本')
})

test('守門：說明裡沒有金鑰、內部網址與後台網址、使用者專屬路徑；路徑用通用寫法', () => {
  const all = JSON.stringify(GUIDES)
  assert.ok(!/https?:\/\//i.test(all), '不放任何網址')
  assert.ok(!/supabase|firebase|hwtahctsgjcemtwzlvnq|127\.0\.0\.1|localhost/i.test(all))
  assert.ok(!/sk-[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{20,}|[A-Za-z0-9+/]{40,}={0,2}/.test(all), '不像金鑰的長字串')
  assert.ok(!/[A-Za-z]:\Users\|cwen0708|D:\Github|C:\Users/.test(all), '不放個人路徑')
  assert.ok(!all.includes('收發室'), '對使用者不說「收發室」（擁有者 #38、#104）：說「ASN」或實際做什麼')
  for (const g of GUIDES) for (const b of g.blocks) assert.ok(!/<[a-z/][^>]*>/i.test(b.t), `${g.key} 不放 HTML`)
})

test('#7065 步驟編號：同一個小標底下一路往下數，中間夾指令或說明不歸零；遇到小標才重數；不改原資料', () => {
  const rows = numbered([{ k: 'h', t: 'a' }, { k: 'li', t: 'x' }, { k: 'li', t: 'y' }, { k: 'code', t: 'c' }, { k: 'li', t: 'z' }, { k: 'p', t: 'p' }, { k: 'li', t: 'q' }, { k: 'h', t: 'b' }, { k: 'li', t: 'r' }])
  assert.deepEqual(rows.map(r => r.n), [0, 1, 2, 0, 3, 0, 4, 0, 1])
  assert.equal(GUIDES[0].blocks.some(b => 'n' in b), false)
  for (const g of GUIDES) {
    let want = 0
    for (const r of numbered(g.blocks)) {
      if (r.k === 'h') want = 0
      if (r.k === 'li') assert.equal(r.n, ++want, `${g.key}：${r.t}`)
    }
  }
})

test('#7065 群組的篇目寫到「＋」裡和群組選單裡的每一項', () => {
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const picker = [...list.matchAll(/groupFlow\.open(?:Create|Join)\(\)">([^<…]+)…?</g)].map(m => m[1])
  assert.deepEqual(picker, ['建立群組', '加入群組'])
  const said = ['groups', 'invite'].map(text).join('\n')
  for (const must of [...picker, ...groupMenuItems({ room: true }).map(i => i.label)]) assert.ok(said.includes(`「${must}」`), `沒有提到「${must}」`)
})

test('守門：指引畫面一律用文字插值（沒有 v-html）；點一篇開聊天窗（整合＝右邊分頁、分離＝獨立視窗），不再彈對話框；沒有任何外部腳本', () => {
  const dir = new URL('../../ui/', import.meta.url)
  const read = f => fs.readFileSync(new URL(f, dir), 'utf8').replace(/\r\n/g, '\n')
  const html = read('pages/list/list.html'), js = read('pages/list/list.js'), doc = read('lib/settings/guide-doc.mjs'), panelHtml = read('pages/panel/panel.html'), panelJs = read('pages/panel/panel.js')
  const guideBlock = /<div class="list guide-list"[\s\S]*?<\/asn-guide-page>/.exec(html)[0]
  assert.ok(!/v-html/.test(guideBlock), '指引清單不用 v-html')
  assert.ok(doc.includes('numbered(props.guide.blocks)') && /export const GuideDoc/.test(doc))
  assert.ok(js.includes("app.component('guide-doc', GuideDoc)") && panelJs.includes("app.component('guide-doc', GuideDoc)"), '兩邊用同一個元件')
  assert.ok(!html.includes('guide-tab') && !html.includes('guide-pane') && !/view === 'guide'/.test(html), '舊的右邊指引分頁（view 切換）都拿掉了')
  assert.ok(!/rightView|openGuide\b|hideGuide|showGuide|openedGuide|openGuideDlg|dlg\.kind|closeDlg/.test(js + html), '舊的分頁與對話框邏輯都拿掉了')
  assert.ok(!/<script[^>]+src="https?:/.test(html + panelHtml), '不載入外部腳本')
})
