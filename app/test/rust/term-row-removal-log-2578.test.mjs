// #2578 ① 守門：每一條把列從終端對照表（sessions／parked／adopted）拿掉的路都要寫一行進 ui.log，含終端編號與原因。
// 由來：終端服務結束那一輪，夥伴列不知道在哪一處被拿掉，ui.log 沒有任何一行，事後查不出來。
// 做法：只讀原始碼文字（不編 Rust）。對照表是 term 模組私有的，只有 term.rs 和它的子模組改得到，掃這些檔的正式程式碼：
//   ① 移除寫法出現的地方（哪個檔、哪個函式、對哪一份名單、幾次）要和下面的清單完全一樣；多一處沒登記的就紅
//   ② 清單上每一處在同一個函式裡要有指定的那一行紀錄（elog!／view_log 在電腦版都寫進 ui.log，見 log-guard-2104）
// 後面幾支是還原驗證：在記憶體裡把紀錄拿掉、註解掉、或塞一處新的移除，確認真的抓得到。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const LAUNCH = new URL('../../src-tauri/src/launch/', import.meta.url)
const read = name => fs.readFileSync(new URL(name, LAUNCH), 'utf8').replace(/\r\n/g, '\n')

/** 整行註解拿掉：註解掉的紀錄不算數，註解裡提到的移除寫法也不算 */
const stripComments = src => src.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')

/** term.rs 和它掛的正式子模組（測試模組不看）。新掛的子模組會自動掃到 */
function loadSources() {
  const term = read('term.rs')
  const out = { 'term.rs': term }
  const decl = /((?:^[ \t]*#\[[^\n]*\]\n)*)^(?:pub(?:\([a-z]+\))? )?mod ([a-z_0-9]+);/gm
  for (const m of term.matchAll(decl)) {
    const [, attrs, mod] = m
    if (/cfg\([^\n]*\btest\b/.test(attrs)) continue
    const path = /#\[path = "([^"]+)"\]/.exec(attrs)
    const file = path ? path[1] : `term/${mod}.rs`
    out[file] = read(file)
  }
  return out
}

/** 只留正式程式碼：測試模組已經是獨立檔（`#[cfg(test)] mod x;`），loadSources 不會讀它們 */
function prod(file, src) {
  assert.ok(!/\n#\[cfg\(test\)\]\nmod [a-z_0-9]+ \{/.test(src), `${file} 又長出行內的測試模組：搬到獨立檔，掃描才看得到正式碼的全部`)
  return stripComments(src)
}

const REMOVALS = [
  // 名單.會拿掉東西的方法(
  { re: /\b(sessions|parked|adopted)\s*\.\s*(retain|retain_mut|remove|swap_remove|drain|clear|truncate|pop|extract_if|split_off|dedup|dedup_by|dedup_by_key)\s*\(/g, op: m => m[2] },
  // 整份換掉
  { re: /\.\s*(sessions|parked|adopted)\s*=(?!=)/g, op: () => '=' },
  // 整份取走
  { re: /\b(?:take|replace|swap)\s*\(\s*&mut\s+[^;]*?\.\s*(sessions|parked|adopted)\b/g, op: () => 'take' },
]

/** 從 index 所在的函式開頭到下一個函式開頭之前 */
function enclosing(code, index) {
  const fns = [...code.matchAll(/\bfn\s+([^\s(<]+)\s*[(<]/g)]
  let i = -1
  while (i + 1 < fns.length && fns[i + 1].index < index) i++
  if (i < 0) return { name: '（函式外）', body: '' }
  return { name: fns[i][1], body: code.slice(fns[i].index, fns[i + 1]?.index ?? code.length) }
}

// 經 doomed_rows／log_rows_removed 的寫法：拿掉之前先取說法 → 拿掉 → 寫紀錄
const viaHelper = [/let removed = doomed_rows\(&g\.sessions, \|x\| x == (?:snap\.)?id\);\s*g\.sessions\.retain\(\|s\| s\.id != (?:snap\.)?id\);[\s\S]*?\blog_rows_removed\(&removed, /]
const startupLogs = [
  /Row::Gone \{ why, exited \} => \{\s*view_log\(&format!\("[^"]*從對照表移除：\{why\}（編號 \{\}）", row_label\(&term\), term\.id\)\);/,
  /view_log\(&format!\("[^"]*從對照表移除（編號 \{\}）：[^"]+", row_label\(&term\), term\.id\)\);\s*continue;/,
]

// 清單：檔 函式 名單.寫法 → 次數與必須有的紀錄。新增移除點要先補紀錄，再登記在這裡
const POINTS = {
  'term/open.rs stop_gui sessions.retain': { count: 1, need: viaHelper },
  'term/open.rs open_staged sessions.retain': { count: 1, need: viaHelper },
  'term/open.rs open_mux sessions.retain': { count: 1, need: viaHelper },
  'term/lookup.rs stop_p sessions.retain': { count: 1, need: viaHelper },
  'term/store_ops.rs verify_mux sessions.retain': { count: 1, need: viaHelper },
  'term/store_ops.rs verify_window sessions.retain': { count: 1, need: viaHelper },
  'term/lookup.rs stop_p adopted.retain': {
    count: 1,
    need: [/g\.adopted\.retain\([^;]*;[\s\S]*?if removed \{\s*elog!\("終端對照表：拿掉一列接手的窗格（編號 \{id\}），原因：[^"]+"\);/],
  },
  'term/store_ops.rs verify_window adopted.retain': {
    count: 1,
    need: [/g\.adopted\.retain\([^;]*;[\s\S]*?if adopted_removed \{\s*elog!\("終端對照表：拿掉一列接手的窗格（編號 \{\}），原因：[^"]+", snap\.id\);/],
  },
  'term/mux_ops.rs sweep_exited sessions.retain': {
    count: 1,
    need: [/for \([^)]*\) in &dead \{[^}]*?elog!\("終端：夥伴自己結束了，收掉它的窗格（編號 \{id\}）"\);[\s\S]*?g\.sessions\.retain\(/],
  },
  'term/mux_ops.rs sweep_missing sessions.retain': {
    count: 1,
    need: [/g\.sessions\.retain\([\s\S]*?for id in &gone \{\s*elog!\("終端：服務裡已經沒有這個窗格，拿掉對照表的列（編號 \{id\}）"\);/],
  },
  // 啟動時整份放回（那時表是空的）：沒放回去的列在迴圈裡各寫一行
  'term_reclaim.rs reclaim sessions.=': { count: 1, need: startupLogs },
  'term_reclaim.rs reclaim parked.=': { count: 1, need: startupLogs },
  // 兩處：搬回可操作的表（接回來了）、確定不在了
  'term_reclaim.rs retry_parked_at parked.remove': {
    count: 2,
    need: [
      /Row::Restored \{ session, probed \} => \{\s*g\.parked\.remove\(pos\);[\s\S]*?lines\.push\(format!\("[^"]*接回來了/,
      /Row::Gone \{ why, exited \} => \{\s*g\.parked\.remove\(pos\);[\s\S]*?lines\.push\(format!\("[^"]*從對照表移除：\{why\}（編號 \{\}）", row_label\(&term\), term\.id\)\);/,
      /for l in &lines \{\s*view_log\(l\);/,
    ],
  },
  // 不是拿掉：同一個編號的舊列換成新列，緊接著放回去
  'term_spawn_recover.rs park_unsure parked.retain': { count: 1, need: [/g\.parked\.retain\(\|t\| t\.id != id\);\s*g\.parked\.push\(row\);/] },
}

// 兩支共用寫法本身：夥伴列才帶名字；一列一行、含原因
const HELPERS = [
  ['doomed_rows 帶終端編號、夥伴列才帶名字', /fn doomed_rows\([\s\S]*?partner_label\(&s\.id, &s\.title\)\.filter\(\|_\| !s\.kind\.is_empty\(\)\)[\s\S]*?format!\("編號 \{\}，夥伴「\{name\}」", s\.id\)[\s\S]*?format!\("編號 \{\}", s\.id\)/],
  ['log_rows_removed 一列寫一行、含原因', /fn log_rows_removed\(rows: &\[String\], why: &str\) \{\s*for row in rows \{\s*elog!\("終端對照表：拿掉一列（\{row\}），原因：\{why\}"\);/],
]

function problems(sources) {
  const found = new Map()
  for (const [file, src] of Object.entries(sources)) {
    const code = prod(file, src)
    for (const { re, op } of REMOVALS) {
      for (const m of code.matchAll(re)) {
        const fn = enclosing(code, m.index)
        const key = `${file} ${fn.name} ${m[1]}.${op(m)}`
        const hit = found.get(key) ?? { count: 0, body: fn.body }
        hit.count++
        found.set(key, hit)
      }
    }
  }
  const bad = []
  for (const [key, hit] of found) {
    const want = POINTS[key]
    if (!want) bad.push(`沒登記的移除點：${key}（拿掉對照表的列要寫 ui.log，含終端編號與原因，再登記到本檔 POINTS）`)
    else if (hit.count !== want.count) bad.push(`移除點次數不對：${key} 登記 ${want.count} 處、實際 ${hit.count} 處`)
    else for (const re of want.need) if (!re.test(hit.body)) bad.push(`缺紀錄：${key}，找不到 ${re}`)
  }
  for (const key of Object.keys(POINTS)) if (!found.has(key)) bad.push(`清單過期：${key} 在原始碼裡找不到了`)
  const term = prod('term/helpers.rs', sources['term/helpers.rs'])
  for (const [what, re] of HELPERS) if (!re.test(term)) bad.push(`共用寫法不對：${what}`)
  return bad
}

const SOURCES = loadSources()

test('#2578 每一條拿掉終端對照表列的路都寫進 ui.log', () => {
  for (const f of ['term.rs', 'term/open.rs', 'term/lookup.rs', 'term/store_ops.rs', 'term/mux_ops.rs', 'term/helpers.rs', 'term_reclaim.rs', 'term_spawn_recover.rs', 'term_state.rs']) assert.ok(f in SOURCES, `掃描漏了 ${f}`)
  assert.deepEqual(problems(SOURCES), [])
})

// 一行紀錄的特徵：下面兩支逐一拿掉、註解掉，每一行都要讓守門紅
const LOG_LINE = /log_rows_removed\(&removed, |elog!\("終端對照表：拿掉一列|elog!\("終端：夥伴自己結束了|elog!\("終端：服務裡已經沒有這個窗格|format!\("終端對照表：[^"]*(從對照表移除|接回來了)/

function eachLogLine(change) {
  let n = 0
  for (const [file, src] of Object.entries(SOURCES)) {
    const code = src
    const lines = code.split('\n')
    lines.forEach((line, i) => {
      if (line.trim().startsWith('//') || !LOG_LINE.test(line)) return
      const next = src.split('\n')
      next[i] = change(line)
      n++
      assert.notDeepEqual(problems({ ...SOURCES, [file]: next.join('\n') }), [], `${file} 第 ${i + 1} 行的紀錄沒了，守門卻沒紅：${line.trim()}`)
    })
  }
  return n
}

// 6 處經共用寫法、共用寫法本身 1 行、接手窗格 2 行、原本就有的 2 行、認回與重試 4 行
const LOG_LINES = 15

test('#2578 還原驗證：任何一行紀錄拿掉就紅', () => {
  assert.equal(eachLogLine(() => ''), LOG_LINES)
})

test('#2578 還原驗證：紀錄被註解掉也紅', () => {
  assert.equal(eachLogLine(line => `// ${line}`), LOG_LINES)
})

test('#2578 還原驗證：新增沒紀錄的移除點會紅', () => {
  const inject = (file, extra) => {
    const src = SOURCES[file]
    const marker = '\npub(super) fn partner_label<'
    const next = file === 'term/helpers.rs' ? src.replace(marker, () => `\n${extra}\n${marker}`) : `${src}\n${extra}\n`
    assert.notEqual(next, src)
    return problems({ ...SOURCES, [file]: next })
  }
  const cases = [
    ['term/helpers.rs', 'fn 新的路(g: &mut Inner) { g.sessions.retain(|_| false); }'],
    ['term/helpers.rs', 'fn 新的路(g: &mut Inner) {\n    g.sessions\n        .remove(0);\n}'],
    ['term/helpers.rs', 'fn 新的路(g: &mut Inner) { let _ = std::mem::take(&mut g.sessions); }'],
    ['term_reclaim.rs', 'fn 新的路(g: &mut Inner) { g.parked.clear(); }'],
    ['term_state.rs', 'fn 新的路(g: &mut Inner) { g.adopted.drain(..); }'],
    ['term_spawn_recover.rs', 'fn 新的路(g: &mut Inner) { g.sessions = Vec::new(); }'],
  ]
  for (const [file, extra] of cases) assert.ok(inject(file, extra).some(p => p.startsWith('沒登記的移除點')), `${file} 塞了沒紀錄的移除點卻沒紅：${extra}`)
  // 在已登記的函式裡多拿一次也要紅（不能靠同一個函式裡原本那行紀錄混過去）
  const host = Object.keys(SOURCES).find(f => SOURCES[f].includes('g.sessions.retain(|s| s.id != id);'))
  assert.ok(host, '找不到含 g.sessions.retain(|s| s.id != id); 的檔')
  const twice = SOURCES[host].replace('g.sessions.retain(|s| s.id != id);', m => `${m} g.sessions.retain(|s| s.id != id);`)
  assert.ok(problems({ ...SOURCES, [host]: twice }).some(p => p.startsWith('移除點次數不對')))
})
