import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPathLike, pathsIn, splitRow, ticked } from '../helpers/outlet-map.mjs'
import { FILE_TYPES } from '../../ui/lib/photo/photo.mjs'
import { VIEWABLE_TYPES } from '../../ui/lib/web/web-attach.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const DECISION_HEAD = ['方案', '做法', '成本與代價', '影響哪些後續工作']

const doc = read('docs/design/FILES.md')
const section = n => {
  const from = doc.search(new RegExp(`^## ${n}\\. `, 'm'))
  assert.ok(from >= 0, `規劃文件沒有第 ${n} 節`)
  const next = doc.slice(from + 3).search(/^## /m)
  return next < 0 ? doc.slice(from) : doc.slice(from, from + 3 + next)
}
const subsections = text => text.split(/^### /m).slice(1).map(t => ({ title: t.slice(0, t.indexOf('\n')), body: t }))
const tableOf = (text, head) => {
  const lines = text.split('\n')
  const at = lines.findIndex(l => l.startsWith('|') && splitRow(l).join('|') === head.join('|'))
  assert.ok(at >= 0, `找不到「${head.join('｜')}」這張表`)
  const end = lines.findIndex((l, i) => i > at && !l.startsWith('|'))
  return lines.slice(at + 2, end < 0 ? undefined : end).map(splitRow)
}
const fullRows = (text, head) => {
  const rows = tableOf(text, head)
  for (const r of rows) {
    assert.equal(r.length, head.length, `「${r[0]}」欄數不對`)
    r.forEach((cell, i) => assert.ok(cell, `「${r[0]}」的「${head[i]}」是空的`))
  }
  return rows
}
const checkDecisions = (n, titles) => {
  const found = subsections(section(n)).filter(s => s.title.includes('待擁有者決定：'))
  assert.deepEqual(found.map(s => s.title.split('待擁有者決定：')[1]), titles)
  for (const s of found) {
    const rows = fullRows(s.body, DECISION_HEAD)
    assert.ok(rows.length >= 3, `「${s.title}」只有 ${rows.length} 個方案`)
    assert.doesNotMatch(s.body, /建議選|建議採|推薦|較好的是|應該選/, `「${s.title}」替擁有者選了`)
  }
}
const checkSettled = (n, title, marks) => {
  const found = subsections(section(n)).find(s => s.title.includes(title)) ?? assert.fail(`第 ${n} 節少了「${title}」`)
  assert.doesNotMatch(found.body, /待擁有者決定/, `「${title}」已經定了，不再列待決`)
  for (const m of marks) assert.ok(found.body.includes(m), `「${title}」要寫明：${m}`)
}
const sources = [...new Set(pathsIn(section(1)))].filter(p => fs.statSync(path.join(root, p), { throwIfNoEntry: false })?.isFile())
const checkNames = (n, extra = []) => {
  const text = section(n).replace(/^ *```[\s\S]*?^ *```$/gm, '')
  const gone = pathsIn(text).filter(isPathLike).filter(p => p.includes('/') && !fs.existsSync(path.join(root, p)))
  assert.deepEqual(gone, [], '寫到的檔案不在')
  const code = [...sources, ...extra, ...pathsIn(text).filter(p => p.includes('/'))].map(read).join('\n')
  const names = ticked(text).filter(t => !t.includes('/'))
  const missing = names.filter(t => !new RegExp(`(?<![\\w])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`).test(code))
  assert.deepEqual([...new Set(missing)], [], '反引號只放現在程式裡找得到的名字')
}

test('#6380 管理一節的六件事都有做法、要多記什麼、怎麼跟清理與上限並存、分期', () => {
  const rows = fullRows(section(2), ['要做到的事', '要做到的樣子', '資料要多記什麼', '跟 30 天清理、每台容量上限怎麼並存', '分期'])
  assert.deepEqual(rows.map(r => r[0]), ['誰做的', '歸屬', '版本', '搜尋', '留存', '容量'])
  for (const r of rows) assert.match(r[4], /第 \d 期/, `「${r[0]}」沒寫第幾期`)
})

test('#6380 管理一節待擁有者決定的兩件事各有三個以上方案，沒有替他選；容量照已定的寫，專案沿用名單那一份', () => {
  checkDecisions(2, ['檔案要不要能長期保存', '版本怎麼認定'])
  checkSettled(2, '容量上限', ['#6445', '#6718', '整個帳號合計 2 GB'])
  checkSettled(2, '專案沿用名單的「專案」', ['#5966', '一則對話只屬於一個專案', '推出來的，不是擁有者直接答的'])
})

test('#6380 管理一節用到的現成名字都還在程式裡', () => {
  checkNames(2, [
    'app/ui/lib/photo/photo.mjs',
    'supabase/migrations/20261022000100_partner_id.sql',
    'supabase/migrations/20261204110000_room_partner_id.sql',
    'supabase/migrations/20261221400000_limit_tables.sql',
  ])
})

test('#6382 白名單每一種型別都寫了現在能不能看、規劃怎麼看、三個平台與代價，現在欄和程式一致', () => {
  const rows = fullRows(section(3), ['型別', '現在', '規劃怎麼看', '電腦', '手機', '網頁', '代價'])
  const mimes = { 照片: 'image/webp', ...FILE_TYPES }
  assert.deepEqual(rows.map(r => r[0]).sort(), Object.keys(mimes).sort())
  for (const r of rows) assert.equal(r[1], VIEWABLE_TYPES.includes(mimes[r[0]]) ? '能看' : '不能看', `「${r[0]}」的現在欄和程式不同`)
  assert.equal(Object.values(FILE_TYPES).includes('text/html'), false, '白名單已經收 HTML，3.2 要改成現況')
})

test('#6382 成品頁隔離：三道檢查、三個平台都有做法，留言每種型別都寫了位置', () => {
  assert.equal(fullRows(section(3), ['哪一道', '現在', '改成']).length, 3)
  assert.deepEqual(fullRows(section(3), ['平台', '做法', '限制']).map(r => r[0]), ['電腦', '手機', '網頁'])
  const covered = fullRows(section(3), ['型別', '位置寫成什麼']).flatMap(r => r[0].split('、'))
  assert.deepEqual(covered.sort(), ['照片', '成品頁', ...Object.keys(FILE_TYPES)].sort())
})

test('#6382 查看一節待擁有者決定的兩件事各有三個以上方案，沒有替他選；第一批與不做 pdf 照擁有者定的寫', () => {
  checkDecisions(3, ['成品頁能不能跑腳本', '成品頁的留言帶到多細的位置'])
  checkSettled(3, '第一批：txt、csv、json', ['#7184', '#3109', '擁有者直接說的', '推出來的，不是擁有者直接答的'])
  const plan = Object.fromEntries(fullRows(section(3), ['型別', '現在', '規劃怎麼看', '電腦', '手機', '網頁', '代價']).map(r => [r[0], r[2]]))
  assert.deepEqual(Object.keys(plan).filter(k => plan[k].startsWith('第一批')).sort(), ['csv', 'json', 'txt'])
  assert.match(plan.pdf, /^不做/)
  assert.doesNotMatch(section(3), /第幾頁/)
})

test('#6382 查看一節用到的現成名字都還在程式裡', () => {
  checkNames(3, [
    'app/src-tauri/src/lib/relay_ui_cmds.rs',
    'app/ui/lib/chat/reply-quote.mjs',
    'app/ui/lib/photo/annotator.mjs',
    'app/ui/lib/core/core.mjs',
  ])
})

test('#6384 權限表五種身分、六個動作每格都有現在與規劃', () => {
  const head = ['身分', '看', '下載', '改', '分享', '撤回', '刪除']
  const rows = fullRows(section(4), head)
  assert.deepEqual(rows.map(r => r[0]), ['自己（檔案的主人）', '好友', '客戶／受邀者', '群組成員', 'AI 夥伴'])
  for (const r of rows) r.slice(1).forEach((cell, i) => assert.match(cell, /^現在：.+<br>規劃：.+/, `「${r[0]}」的「${head[i + 1]}」缺現在或規劃`))
})

test('#6384 離開群組、撤回、刪除各有一段；受邀者三級照真人好友與群組現有的定義', () => {
  const titles = subsections(section(4)).map(s => s.title)
  for (const t of ['人離開或被移出群組之後', '撤回', '刪除']) assert.ok(titles.some(x => x.endsWith(` ${t}`)), `少了「${t}」一段`)
  assert.deepEqual(fullRows(section(4), ['原本三級', '現在的定義', '對檔案的意思']).map(r => r[0]), ['只看', '能問', '能做'])
  assert.ok(read('docs/design/HUMANS-AND-GROUPS.md').includes('| 拿掉三段權限 |'), '真人好友與群組不再寫拿掉三段權限，4.2 的對照要跟著改')
  const groups = read('supabase/functions/_shared/groups.ts')
  assert.doesNotMatch(groups, /MEMBER_PERMS|memberPermCheck/, '程式又看級別了，4.2 要改')
  assert.match(groups, /p_perm: null/, '建立邀請又寫級別了，4.2 要改')
  assert.match(section(4), /寫檔案一律算執行，扣一張執行卡/)
})

test('#6384 權限一節待擁有者決定的兩件事各有三個以上方案，沒有替他選；好友看得到什麼照已定的寫', () => {
  checkSettled(4, '好友看得到什麼', ['#3069', '擁有者直接說的', '推出來的，不是擁有者直接答的'])
  checkDecisions(4, ['已經下載的檔，撤回後怎麼算', '誰能刪別人寄的檔'])
})

test('#6384 權限一節用到的現成名字都還在程式裡', () => {
  checkNames(4, ['supabase/functions/_shared/groups.ts'])
})
