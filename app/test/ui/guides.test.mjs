import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { GUIDES, GUIDE_KEYS, guideByKey, numbered } from '../../ui/lib/settings/guides.mjs'
import { TOP_TABS } from '../../ui/lib/roster/tabs.mjs'
import { BAR_LABEL, MoreMenuButton, groupMenuItems } from '../../ui/lib/chat/actionbar.mjs'

test('指引清單：五篇、順序與鍵固定、每篇有標題與副標、內容有步驟', () => {
  assert.deepEqual(GUIDE_KEYS, ['start', 'bridge', 'cloud', 'groups', 'faq'])
  assert.deepEqual(GUIDES.map(g => g.title), ['開始使用 ASN', '讓這台電腦的 Claude 視窗出現在名單上', '讓雲端 AI 代理加入', '群組怎麼用', '常見問題'])
  assert.equal(new Set(GUIDE_KEYS).size, GUIDES.length)
  for (const g of GUIDES) {
    assert.ok(g.title && g.sub, g.key)
    assert.ok(g.blocks.length >= 5, `${g.key} 內容太少`)
    assert.ok(g.blocks.some(b => b.k === 'li'), `${g.key} 沒有步驟`)
    for (const b of g.blocks) { assert.ok(['h', 'p', 'li', 'code', 'note'].includes(b.k), `${g.key} 區塊種類 ${b.k}`); assert.ok(typeof b.t === 'string' && b.t.trim(), `${g.key} 有空區塊`) }
  }
  assert.equal(guideByKey('bridge').title, GUIDES[1].title)
  assert.equal(guideByKey('nope'), null)
})

test('指引內容的出處：各篇提到的關鍵步驟都在（對照 repo 文件）', () => {
  const text = k => guideByKey(k).blocks.map(b => b.t).join('\n')
  assert.ok(/1 到 40 個字/.test(text('start')) && /選「顯示為離線」時，你其他設備的名單/.test(text('start')))
  assert.ok(/登入/.test(text('bridge')) && /固定開啟/.test(text('bridge')) && /bridge\.log/.test(text('bridge')) && /改由 ASN 負責/.test(text('bridge')))
  assert.ok(!/邀請碼|Node\.js 22|解除安裝\.cmd|zip/.test(text('bridge')), '不再有舊版 Node 橋的安裝步驟')
  assert.ok(/＋雲端代理/.test(text('cloud')) && /ASN_RELAY_KEY/.test(text('cloud')) && /inbox\.mjs/.test(text('cloud')) && /send\.mjs/.test(text('cloud')) && /--reply-to/.test(text('cloud')))
  const skill = fs.readFileSync(new URL('../../../site_official/public/skill/asn-cloud-agent.md', import.meta.url), 'utf8')
  const cmds = guideByKey('cloud').blocks.filter(b => b.k === 'code' && b.t.startsWith('node ')).map(b => b.t.split(' '))
  assert.ok(cmds.length >= 6, '雲端指引的指令太少，檢查規則可能失效')
  for (const [, file, ...args] of cmds) {
    assert.ok(fs.existsSync(new URL(`../../../plugins/cloud-agent/node/${file}`, import.meta.url)), `雲端代理範本沒有 ${file}`)
    for (const flag of args.filter(a => a.startsWith('--'))) assert.ok(skill.includes(flag), `官網技能沒有 ${file} 的參數 ${flag}`)
  }
  assert.ok(!/relay\/(machine|cloud-agent)|boot\.example/.test(text('cloud')), '不指向已刪除的舊腳本')
  assert.ok(/asn-cli room --rooms/.test(text('groups')) && /--room-read/.test(text('groups')) && /只讀/.test(text('groups')))
  for (const w of ['沒回覆', '名字改了', '狀態燈', '震動']) assert.ok(guideByKey('faq').blocks.some(b => b.k === 'h' && b.t.includes(w)), w)
})

test('守門：說明裡沒有金鑰、內部網址與後台網址、使用者專屬路徑；路徑用通用寫法', () => {
  const all = JSON.stringify(GUIDES)
  assert.ok(!/https?:\/\//i.test(all), '不放任何網址')
  assert.ok(!/supabase|firebase|hwtahctsgjcemtwzlvnq|127\.0\.0\.1|localhost/i.test(all))
  assert.ok(!/sk-[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{20,}|[A-Za-z0-9+/]{40,}={0,2}/.test(all), '不像金鑰的長字串')
  assert.ok(!/[A-Za-z]:\Users\|cwen0708|D:\Github|C:\Users/.test(all), '不放個人路徑')
  assert.ok(all.includes('%USERPROFILE%'), '用 %USERPROFILE% 的通用寫法')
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

test('#7065 「群組怎麼用」提到的按鈕、選單、分頁都是畫面上真的有的字；不再說 ASN 只能看', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  const blocks = guideByKey('groups').blocks
  const quoted = new Set(blocks.filter(b => b.k === 'li' && !/trust=/.test(b.t)).flatMap(b => [...b.t.matchAll(/「([^」]+)」/g)].map(m => m[1])))
  const picker = [...read('pages/list/list.html').matchAll(/groupFlow\.open(?:Create|Join)\(\)">([^<…]+)…?</g)].map(m => m[1])
  assert.deepEqual(picker, ['建立群組', '加入群組'])
  const onScreen = new Set(['＋', ...picker, ...TOP_TABS.map(t => t.label), ...groupMenuItems({ room: true }).map(i => i.label), BAR_LABEL.manage, MoreMenuButton.props.label.default])
  assert.deepEqual([...quoted].filter(q => !onScreen.has(q)), [])
  for (const must of [...picker, ...groupMenuItems({ room: true }).map(i => i.label)]) assert.ok(quoted.has(must), `沒有提到「${must}」`)
  assert.doesNotMatch(blocks.map(b => b.t).join('\n'), /只能「看」|都不在 ASN 裡做|「視窗」分類|寄信指令/)
})

test('#7065 寫到 Windows 資料夾位置的地方，同一句也寫 Linux 的位置', () => {
  const lines = GUIDES.flatMap(g => g.blocks).map(b => b.t).filter(t => t.includes('%USERPROFILE%'))
  assert.equal(lines.length, 3)
  for (const t of lines) assert.match(t, /（Linux 是 ~\/\.asn/)
})

test('守門：指引畫面一律用文字插值（沒有 v-html）；點一篇開聊天窗（整合＝右邊分頁、分離＝獨立視窗），不再彈對話框；沒有任何外部腳本', () => {
  const dir = new URL('../../ui/', import.meta.url)
  const read = f => fs.readFileSync(new URL(f, dir), 'utf8').replace(/\r\n/g, '\n')
  const html = read('pages/list/list.html'), js = read('pages/list/list.js'), doc = read('lib/settings/guide-doc.mjs'), panelHtml = read('pages/panel/panel.html'), panelJs = read('pages/panel/panel.js')
  const guideBlock = /<div class="list guide-list"[\s\S]*?<\/ul>/.exec(html)[0]
  assert.ok(!/v-html/.test(guideBlock), '指引清單不用 v-html')
  assert.ok(doc.includes('numbered(props.guide.blocks)') && /export const GuideDoc/.test(doc))
  assert.ok(js.includes("app.component('guide-doc', GuideDoc)") && panelJs.includes("app.component('guide-doc', GuideDoc)"), '兩邊用同一個元件')
  assert.ok(!html.includes('guide-tab') && !html.includes('guide-pane') && !/view === 'guide'/.test(html), '舊的右邊指引分頁（view 切換）都拿掉了')
  assert.ok(!/rightView|openGuide\b|hideGuide|showGuide|openedGuide|openGuideDlg|dlg\.kind|closeDlg/.test(js + html), '舊的分頁與對話框邏輯都拿掉了')
  assert.ok(!/<script[^>]+src="https?:/.test(html + panelHtml), '不載入外部腳本')
})
