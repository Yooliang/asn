// PR 範本檢查：先搜再寫（#2773 第 2 項）。第四項「新增的共用東西」列了新東西（說明不是「無」「沒有」加結尾／空白／標點／「新」開頭）時，PR 說明要另有自成一行的
// 「先搜再寫：搜過哪些關鍵字、找到哪些現成的、為什麼不能用」；機器只擋沒填，不擋寫了什麼，簽核的人照那些關鍵字再搜一次。
// 既有的四項必填、只改一邊、復發在 pr-checklist.test.mjs（那支已到長度上限，不能再加）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { SEARCH_FIRST_HOW, SEARCH_KEY, declaresNone, evaluate, parseChecklist, searchFirstCheck } from '../../../ci/pr-checklist.mjs'

const root = new URL('../../../', import.meta.url)
const TEMPLATE = fs.readFileSync(new URL('.github/pull_request_template.md', root), 'utf8').replace(/\r\n/g, '\n')
const SCRIPT = fileURLToPath(new URL('ci/pr-checklist.mjs', root))

const body = (reuse, extra = '') => `## 說明
改了設定頁。

## 必填檢查
- [x] **手機和電腦一起改了嗎？** 說明：兩邊共用同一個元件，手機和電腦一起改了
- [x] **測試用的是真資料或真路徑嗎？** 說明：用真資料庫裡實際存的啟動設定當輸入
- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：launcher-term-rows.test.mjs 的「真資料」那條，還原驗證會紅
- [x] **有新增的共用東西嗎？** 說明：${reuse}
${extra}
- [x] **這張少做了什麼？** 說明：無
## 復發單號
（沒有）
`
const LISTED = '新增設定項元件 SettingRow，現成的 SettingToggle 只有開關、沒有下拉，不能用'
const SEARCH = '先搜再寫：搜過 SettingRow、下拉、SettingToggle，只找到只有開關的 SettingToggle，沒有下拉'
const run = (b, extra = {}) => evaluate({ title: 'x', body: b, headRef: 'fix/x', labels: [], files: ['app/ui/pages/list/list.js'], ...extra })
const searchErrors = r => r.errors.filter(e => e.includes('先搜再寫'))

test('範本：第四項底下教人另寫一行「先搜再寫：…」，關鍵字和檢查程式一致；範本原文不算已經寫過', () => {
  assert.equal(SEARCH_KEY, '先搜再寫')
  assert.match(TEMPLATE, /^\s*先搜再寫：…/m, '範本要有「先搜再寫：…」這一行')
  assert.match(TEMPLATE, /沒有新增就不用寫這行/, '範本要講明沒有新增免寫')
  // 第四項勾起來、說明寫了新東西，但「先搜再寫」還是範本的提示字 → 紅
  const filled = TEMPLATE.replace('- [ ] **有新增的共用東西嗎？** 說明：…（', '- [x] **有新增的共用東西嗎？** 說明：新增設定項元件 SettingRow，現成的不能用（')
  const sf = searchFirstCheck(parseChecklist(filled), filled)
  assert.equal(sf.required, true)
  assert.equal(sf.ok, false)
  assert.equal(sf.why, SEARCH_FIRST_HOW)
  // 範本第四項本身沒勾：已經紅在第四項，不再重複報這一項
  assert.equal(searchFirstCheck(parseChecklist(TEMPLATE), TEMPLATE).required, false)
})

test('先搜再寫：列了新東西、沒有這一行 → 紅，訊息講明怎麼辦（另起一行寫、或把說明改成「無」）', () => {
  const r = run(body(LISTED))
  assert.equal(r.pass, false)
  assert.deepEqual(r.errors, [SEARCH_FIRST_HOW], '只有這一項紅')
  assert.match(SEARCH_FIRST_HOW, /另起一行寫「先搜再寫：搜過哪些關鍵字、找到哪些現成的、為什麼不能用」（寫在註解外面）；真的沒有新增，就把說明改成「無」/)
  assert.ok(r.lines.some(l => l.startsWith('- ❌ 先搜再寫：')))
})

test('先搜再寫：只留範本提示字、內容太短、不是自成一行、寫在註解裡 → 都紅', () => {
  for (const [what, extra] of [
    ['範本的提示字', '  先搜再寫：…（有新增才要寫，自成一行：搜過哪些關鍵字）'],
    ['太短：略', '  先搜再寫：略'],
    ['太短：無', '  先搜再寫：無'],
    ['太短：沒有', '先搜再寫：沒有'],
    ['太短：n/a', '先搜再寫：n/a'],
    ['空白', '  先搜再寫：'],
    ['寫在註解裡（範本的註解就是這樣寫的）', `<!--\n  ${SEARCH}\n-->`],
    ['沒有冒號', '先搜再寫 搜過 SettingRow、下拉，只找到只有開關的 SettingToggle'],
  ]) assert.deepEqual(searchErrors(run(body(LISTED, extra))), [SEARCH_FIRST_HOW], what)
  // 寫在說明那一行的後面（不是自成一行）也不算
  assert.deepEqual(searchErrors(run(body(`${LISTED}；${SEARCH}`))), [SEARCH_FIRST_HOW], '接在說明後面不算自成一行')
})

test('先搜再寫：寫好就過（縮排、清單符號、粗體、半形冒號、離第四項很遠的獨立一行都收）；報告帶出內容，提醒簽核的人再搜一次', () => {
  for (const extra of [`  ${SEARCH}`, `- ${SEARCH}`, `  **先搜再寫：** 搜過 SettingRow、下拉，只找到只有開關的 SettingToggle`, SEARCH.replace('：', ': '), `\n\n${SEARCH}\n`]) {
    const r = run(body(LISTED, extra))
    assert.equal(r.pass, true, `${extra}：${r.errors.join('；')}`)
  }
  const line = run(body(LISTED, `  ${SEARCH}`)).lines.find(l => l.startsWith('- ✅ 先搜再寫：'))
  assert.ok(line?.includes('搜過 SettingRow') && line.includes('簽核的人要照這些關鍵字再搜一次'), line)
  // 離第四項很遠、寫在「說明」那一節也收（declared 找整份說明裡自成一行的）
  assert.equal(run(body(LISTED).replace('改了設定頁。', `改了設定頁。\n${SEARCH}`)).pass, true)
})

test('先搜再寫：說明以「無」「沒有」開頭（沒有新增）→ 不要求；有寫也不抱怨', () => {
  for (const d of ['無', '無。', '「無」', '（無）', '**無**', '無（沒有新增，只改既有出口的記錄內容）', '沒有新增共用出口、元件、通知種類或記錄行。新增一個測試檔是因為既有的檔已經到上限']) {
    const r = run(body(d))
    assert.equal(r.pass, true, `${d}：${r.errors.join('；')}`)
    assert.ok(!r.lines.some(l => l.includes('先搜再寫')), `${d}：沒有新增不該出現這一項`)
  }
  assert.equal(run(body('無', `  ${SEARCH}`)).pass, true, '寫了也不抱怨')
  assert.equal(declaresNone('無法確定有沒有新增，可能是 SettingRow'), false, '「無法…」不是沒有新增')
  assert.equal(declaresNone('有一個共用函式 createSheetCloser'), false)
  assert.equal(declaresNone('新增一個共用出口「壓縮窗」'), false)
  assert.equal(declaresNone('一個共用常數 SAVED_OK_TEXT'), false)
  for (const d of ['`無`', '` 無 `', '「無」', '無新增', '沒有', '沒有，因為只改文字', '沒有新加元件', '無;沒有新增', '無—只改文字']) assert.equal(declaresNone(d), true, d)
})

// 真 PR 最常見的寫法是「無新元件…」「沒有新的…」＝沒有新東西；接續詞是「新」，這些不要求先搜再寫（領隊 12-07 裁示），
// 但同樣以「無／沒有」開頭、後面接「現成的，新增…」「框按鈕…」「現成可用…」的，仍然要求（下一案）
test('先搜再寫：「無新元件…」「沒有新的…」（真 PR 的寫法）→ 不要求這一行', () => {
  for (const d of ['無新元件、樣式、提示位置、通知種類。只在既有的 archive.mjs 多匯出一個函式 archiveNoCodeText(key)', '沒有新元件、樣式 class、提示位置、通知種類或共用函式。只新增三句失敗文字常數', '沒有新出口；新增常數 SEQ_MAX 與上表欄位。', '無新的元件或函式；新增 CI 工作 cloud-skill-doc 是為了讓搬位置的既有守門繼續有人跑。', '沒有新的畫面元件、class、提示位置或通知種類。新增的只有測試用函式 extractBase']) {
    assert.equal(declaresNone(d), true, d)
    const r = run(body(d))
    assert.deepEqual(searchErrors(r), [], `${d}：${r.errors.join('；')}`)
    assert.equal(r.pass, true, d)
  }
})

// 「無」「沒有」後面不是結尾、空白、標點、「新」的，是在講新東西（agy 一審：只看開頭兩個字會讓整個檢查被跳過）；
// 「共用」開頭也在這一邊：最近 150 張已合併與開著的 PR 沒有一張靠它放行，「沒有共用元件可用，新增 SettingRow」要寫先搜再寫
test('先搜再寫：「無／沒有」開頭但接的是別的字（沒有現成的，新增…／無框按鈕…／無現成可用…）→ 算有新增，要寫這一行', () => {
  for (const d of ['沒有共用元件可用，新增 SettingRow', '無共用出口，新增 bar 元件', '沒有現成的，新增 SettingRow，現成的 SettingToggle 只有開關、沒有下拉','無現成可用的元件，新增 bar 元件放設定頁頂端', '無框按鈕元件 GhostButton，現成的按鈕都有框', '無法確認現成的有沒有，新增 SettingRow']) {
    assert.equal(declaresNone(d), false, d)
    const r = run(body(d))
    assert.deepEqual(searchErrors(r), [SEARCH_FIRST_HOW], `${d}：${r.errors.join('；')}`)
    assert.equal(run(body(d, `  ${SEARCH}`)).pass, true, `${d}：寫了這一行就過`)
  }
})

test('先搜再寫：「先搜再寫：」那一行和它後面的續行都不算進第四項的說明——「無」加這一行，說明剛好還是「無」', () => {
  const desc = extra => parseChecklist(body('無', extra)).find(x => x.id === 'reuse')
  assert.equal(desc(`  ${SEARCH}`).desc, '無')
  assert.equal(desc(`  ${SEARCH}\n  第二行接著寫搜到的結果`).desc, '無', '內容跨兩行：第二行也不能掉進說明')
  assert.equal(desc(`  ${SEARCH}\n  第二行接著寫搜到的結果\n\n  第三行：沒有現成的，新增 SettingRow`).desc, '無', '跨三行、中間有空行')
  assert.equal(desc(`  ${SEARCH}\n  第二行接著寫搜到的結果`).ok, true)
  // 說明本身跨好幾行、先搜再寫在最後：說明照樣收到那一行為止
  const multi = parseChecklist(body(`新增設定項元件 SettingRow，現成的不能用`, `  第二行補充：下拉選項的寬度\n  ${SEARCH}\n  搜到的第二行`)).find(x => x.id === 'reuse')
  assert.equal(multi.desc.replace(/\s+/g, ' '), '新增設定項元件 SettingRow，現成的不能用 第二行補充：下拉選項的寬度')
})

// 「先搜再寫：」自成一行的行首規則有兩個使用處（declared() 判斷有沒有寫；parseChecklist 判斷說明在哪一行結束），共用同一個 keyLine。
// 這案把兩邊綁在一起：同一行寫法兩邊的判斷必須一致——任何一邊被改弱（少收一種寫法）或改鬆（多收一種）都會有一種寫法兩邊不一致而紅。
test('先搜再寫：行首寫法兩個使用處一致——能算「寫了」的行同時是說明的結尾；不能算的行兩邊都不算', () => {
  const TAIL = '搜過 SettingRow、下拉，只找到只有開關的 SettingToggle'
  const accepted = [`先搜再寫：${TAIL}`, `  先搜再寫：${TAIL}`, `\t先搜再寫：${TAIL}`, `先搜再寫: ${TAIL}`, `先搜再寫 ：${TAIL}`, `- 先搜再寫：${TAIL}`, `* 先搜再寫：${TAIL}`, `> 先搜再寫：${TAIL}`, `  **先搜再寫：** ${TAIL}`, `**先搜再寫**：${TAIL}`, `__先搜再寫__：${TAIL}`]
  for (const v of accepted) {
    const sf = searchFirstCheck(parseChecklist(body(LISTED, v)), body(LISTED, v))
    assert.equal(sf.required, true, `${v}：第四項列了新東西，這一項一定要求`)
    assert.equal(sf.ok, true, `${v}：算寫了`)
    assert.equal(parseChecklist(body('無', `${v}\n  第二行接著寫`)).find(x => x.id === 'reuse').desc, '無', `${v}：是說明的結尾，這行和後面都不掉進說明`)
  }
  const rejected = [`先搜再寫 ${TAIL}`, `說明：先搜再寫：${TAIL}`, `補充先搜再寫：${TAIL}`, `先搜再寫，${TAIL}`, `先搜：${TAIL}`]
  for (const v of rejected) {
    assert.equal(searchFirstCheck(parseChecklist(body(LISTED, v)), body(LISTED, v)).ok, false, `${v}：不算寫了`)
    assert.ok(parseChecklist(body('無', v)).find(x => x.id === 'reuse').desc.includes('搜過 SettingRow'), `${v}：不是結尾，照舊算說明的續行`)
  }
})

test('先搜再寫：用真範本，只把第四項改成「無」、範本那一行「先搜再寫：…」原封不動留著 → 照樣通過（留著不管也不會紅）', () => {
  const none = TEMPLATE.replace(/^- \[ \] (\*\*.+?\*\*) (說明|測試名稱)：….*$/gm, '- [x] $1 $2：這一項已經照實寫了完整的說明')
    .replace('有新增的共用東西嗎？** 說明：這一項已經照實寫了完整的說明', '有新增的共用東西嗎？** 說明：無（沒有新增，這一項照實寫了）')
    .replace('少做了什麼？** 說明：這一項已經照實寫了完整的說明', '少做了什麼？** 說明：無')
  assert.match(none, /^\s*先搜再寫：…/m, '範本那一行還在')
  const r = run(none)
  assert.equal(r.pass, true, r.errors.join('；'))
  assert.ok(!r.lines.some(l => l.includes('先搜再寫')))
  // 對照：第四項改成列了新東西、範本那一行還是提示字 → 紅
  const listed = none.replace('說明：無（沒有新增，這一項照實寫了）', `說明：${LISTED}`)
  assert.deepEqual(searchErrors(run(listed)), [SEARCH_FIRST_HOW])
})

test('先搜再寫：第四項本身沒過（沒勾、空白、範本提示字）→ 只報第四項，不重複報這一項', () => {
  for (const b of [body(LISTED).replace('- [x] **有新增的共用東西嗎？**', '- [ ] **有新增的共用東西嗎？**'), body(''), body('…（沒有新增就填「無」）')]) {
    const r = run(b)
    assert.equal(r.pass, false)
    assert.equal(searchErrors(r).length, 0, r.errors.join('；'))
    assert.equal(r.errors.filter(e => e.includes('新增的共用東西嗎')).length, 1, r.errors.join('；'))
  }
})

test('先搜再寫：豁免的 PR（臨時 CI 載具、release 分支、免檢查表）不要求', () => {
  const b = body(LISTED)
  assert.equal(run(b, { title: 'tmp: CI for #2498' }).pass, true)
  assert.equal(run(b, { headRef: 'release/0.3.7' }).pass, true)
  assert.equal(run(b, { labels: ['免檢查表'], files: ['docs/開發紀律.md', '.github/pull_request_template.md'] }).pass, true)
  // 貼了標籤又改程式：不放行；先搜再寫寫好了，紅的原因只剩「貼了標籤又改程式」，不是先搜再寫那一句
  const abuse = run(body(LISTED, `  ${SEARCH}`), { labels: ['免檢查表'], files: ['app/ui/lib/x.mjs'] })
  assert.equal(abuse.pass, false)
  assert.equal(abuse.errors.length, 1, abuse.errors.join('；'))
  assert.ok(abuse.errors[0].includes('免檢查表') && !abuse.errors[0].includes('先搜再寫'), abuse.errors[0])
  assert.equal(run(b, { labels: ['免檢查表'], files: ['app/ui/lib/x.mjs'] }).pass, false, '沒寫先搜再寫又貼標籤改程式：當然也紅')
})

// 真 PR 的第四項寫法（從最近合併的 PR 摘出來，回放時就是用這批判斷「會不會誤擋」）：沒有新增的照舊過，列了新東西的要有這一行
test('先搜再寫（真 PR 的寫法）：「無（理由）」「沒有新增…」照舊過；「有一個…」「新增…」「一個共用常數…」要求這一行', () => {
  const none = [
    '無（`inbox_start_line` 是 `headless.rs` 內部的私有函式，只有這個模組用）',
    '無（沒有新增函式、元件、樣式；只是把重複的幾份收成既有的一份）',
    '無（沿用既有的 ASN_RELEASE_ISSUE 變數與留言作法）',
    '沒有新增共用出口、元件、通知種類或記錄行。新增一個測試檔是因為既有的檔已經到上限',
  ]
  const listed = [
    '有一個共用函式 `createSheetCloser`（`app/ui/lib/mobile/sheet-closer.mjs`），手機用量抽屜與離線名單共用',
    '有，一個共用元件 `AsnAccountAction`，已登記在 `docs/唯一出口.md`',
    '新增一個共用出口「壓縮窗」`vendors/claude/compact_window.rs`，用來統一百分比與交接門檻的分母',
    '一個共用常數 `SAVED_OK_TEXT`（`photo-inline.mjs`，存檔成功後條上與 log 共用）',
  ]
  for (const d of none) assert.equal(run(body(d)).pass, true, d)
  for (const d of listed) {
    assert.deepEqual(searchErrors(run(body(d))), [SEARCH_FIRST_HOW], d)
    assert.equal(run(body(d, `  ${SEARCH}`)).pass, true, d)
  }
})

// ---------- 命令列：整條路跑一次 ----------
function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prsf-'))
  let tick = 0
  const g = (...a) => {
    const when = `2026-01-01T00:${String(tick++).padStart(2, '0')}:00+08:00`
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } })
    assert.equal(r.status, 0, r.stderr)
  }
  const commit = (msg, file, text) => {
    if (file) { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); g('add', '-A') }
    g('commit', '-q', '--allow-empty', '-m', msg)
  }
  g('init', '-q', '-b', 'main')
  return { dir, g, commit, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('命令列：列了新東西沒寫先搜再寫 → 結束碼 1，補上這一行 → 0', () => {
  const { dir, g, commit, done } = tempRepo()
  try {
    commit('第一筆')
    g('update-ref', 'refs/remotes/origin/main', 'main')   // 腳本比的是 origin/<目標分支>
    g('checkout', '-q', '-b', 'feat/x')
    commit('新設定項', 'app/ui/lib/setting-row.mjs', 'export const SettingRow = 1\n')
    const run = b => {
      const evPath = path.join(dir, 'event.json')
      fs.writeFileSync(evPath, JSON.stringify({ pull_request: { number: 1234, title: 'feat: 新設定項', base: { ref: 'main' }, head: { ref: 'feat/x' }, labels: [], body: b } }))
      return spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_PATH: evPath, GITHUB_STEP_SUMMARY: '' } })
    }
    const bad = run(body(LISTED))
    assert.equal(bad.status, 1, bad.stdout + bad.stderr)
    assert.ok(bad.stdout.includes(`::error::${SEARCH_FIRST_HOW}`), bad.stdout)
    assert.match(bad.stdout, /\*\*沒通過\*\*.+另寫一行「先搜再寫：…」/)
    const good = run(body(LISTED, `  ${SEARCH}`))
    assert.equal(good.status, 0, good.stdout + good.stderr)
    assert.match(good.stdout, /通過。/)
    assert.match(good.stdout, /- ✅ 先搜再寫：搜過 SettingRow/)
    assert.doesNotMatch(good.stdout, /::error::/)
    assert.equal(run(body('無（沒有新增，只改既有出口的記錄內容）')).status, 0, '沒有新增：不用寫這一行')
  } finally { done() }
})
