// #1808 第 16 組守門：終端服務（WezTerm mux）崩潰（#897、#1257、#1253）。
// 崩潰本身（堆疊溢位）無法在單元測試重現；這裡守的是「防線還在」：
//   #1257 Windows 安裝檔只附 ASN 自建、驗過來源證明的 WezTerm，不退回上游官方版；
//   #897  捲動紀錄上限寫明、啟動時不重複讀剛認領的窗格；
//   #1253 服務停了或監看看不到它時一定有訊號（紀錄＋通知）。
// 只讀原始碼文字，不編 Rust。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = rel => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PINS = JSON.parse(rd('build/wezterm-pins.json'))
const FETCH = rd('build/fetch-wezterm.mjs')
const BUILD_WF = rd('.github/workflows/wezterm-build.yml')
const MUX = rd('app/src-tauri/src/launch/mux.rs')
const TERM = rd('app/src-tauri/src/launch/term.rs')
// 12-04 目錄整理（#2479）後監看與探測的程式分散在幾個檔：RECENT_PROBE／probed 欄位在 term.rs、probed.retain 在 term/mux_ops.rs；
// 看不到服務的常數與通知排隊在 mux_watch/blind_notice.rs，事故判斷與寫紀錄留在 mux_watch.rs，每輪的事故處理在 mux_round.rs
const TERM_OPS = rd('app/src-tauri/src/launch/term/mux_ops.rs')
const WATCH = rd('app/src-tauri/src/launch/mux_watch.rs')
const BLIND = rd('app/src-tauri/src/launch/mux_watch/blind_notice.rs')
const ROUND = rd('app/src-tauri/src/launch/mux_round.rs')

test('#1257 Windows 附的 WezTerm 釘在本 repo 自建的 release（asn 後綴、雜湊與大小、簽署 workflow）', () => {
  const b = PINS.windows_bundle
  assert.ok(b, 'wezterm-pins.json 要有 windows_bundle')
  assert.equal(b.repo, 'Yooliang/asn')
  assert.match(b.tag, new RegExp(`^wezterm-${PINS.version}-asn\\.\\d+$`))
  assert.match(b.zip, /-asn\.\d+\.zip$/)
  assert.match(b.sha256, /^[0-9a-f]{64}$/)
  assert.ok(Number.isInteger(b.size) && b.size > 0)
  assert.equal(b.signer_workflow, 'Yooliang/asn/.github/workflows/wezterm-build.yml')
  // 上游官方壓縮檔的雜湊不能被當成 Windows 附檔的雜湊
  assert.notEqual(b.sha256, PINS.windows_zip_sha256)
  // workflow 換新後綴要先進 main 才能發佈，pins 等新 release 發出後才跟上：允許 pins 落後剛好一號（細節與反例在 app/test/rust/wezterm-bundle.test.mjs）
  const rel = /^\s*RELEASE_TAG: 'wezterm-(.+)-asn\.(\d+)'/m.exec(BUILD_WF)
  const pin = /^wezterm-(.+)-asn\.(\d+)$/.exec(b.tag)
  assert.ok(rel && pin && rel[1] === pin[1], '自建 workflow 的 release tag 要和釘的是同一個上游版本')
  assert.ok([0, 1].includes(Number(rel[2]) - Number(pin[2])), `釘的 ${b.tag} 要等於 workflow 的 RELEASE_TAG，或剛好落後一號`)
})

test('#1257 取檔腳本先驗來源證明、再驗雜湊與大小，且不出現上游官方網址、不能略過證明', () => {
  assert.ok(!FETCH.includes('github.com/wezterm/wezterm'), '不退回上游官方下載')
  assert.ok(!/ASN_SKIP_ATTEST|skipAttest/i.test(FETCH), '沒有略過來源證明的開關')
  assert.match(FETCH, /'attestation', 'verify'/)
  assert.match(FETCH, /--signer-workflow/)
  assert.match(FETCH, /refs\/heads\/main/)
  assert.ok(FETCH.indexOf('    verifyAttestation(zipPath)') > 0 && FETCH.indexOf('    verifyAttestation(zipPath)') < FETCH.indexOf('    checkBytes(fs.readFileSync(zipPath)'), '來源證明要先於雜湊核對')
})

test('#1257 自建的 WezTerm release 一律預發行、不搶 latest', () => {
  const lines = BUILD_WF.replace(/\\\n/g, ' ').split('\n').filter(l => /gh\s+release\s+create\b/.test(l) && !/^\s*#/.test(l))
  assert.ok(lines.length >= 1)
  for (const l of lines) assert.ok(/--latest=false\b/.test(l) && /--prerelease\b/.test(l), l.trim().slice(0, 80))
})

test('#897 mux 設定明寫捲動紀錄上限，上限寫進產生的設定檔', () => {
  assert.match(MUX, /pub const SCROLLBACK_LINES: u32 = \d+;/)
  assert.match(MUX, /scrollback_lines = \{SCROLLBACK_LINES\}/, 'config_text 要把上限寫進 mux.lua')
})

test('#897 監看在 RECENT_PROBE 內不重讀剛認領的窗格，過期記錄會丟掉', () => {
  assert.match(TERM, /pub\(crate\) const RECENT_PROBE: Duration = Duration::from_secs\(\d+\);/)
  assert.match(TERM, /probed:/)
  assert.match(TERM_OPS, /g\.probed\.retain\(\|_, at\| at\.elapsed\(\) < RECENT_PROBE\)/, '過期記錄要在 term/mux_ops.rs 的 sweep_exited 丟掉')
  assert.match(TERM_OPS, /\.filter\(\|s\| !g\.probed\.contains_key\(&s\.id\)\)/, '剛認領的窗格這一輪要跳過')
})

test('#1253 服務停了：沒有夥伴也要記一次事故；監看連續看不到服務要寫紀錄並發通知', () => {
  assert.match(BLIND, /pub const BLIND_ROUNDS: u32 = \d+;/)
  assert.match(BLIND, /pub enum BlindEvent\b/)
  assert.match(WATCH, /fn empty_normal_exit\(/, '正常結束（碼 0）才略過')
  // 每輪事故處理（mux_round.rs）也要真的呼叫它，只定義不用等於沒守
  assert.match(ROUND, /if empty_normal_exit\(&inc, &reason\) \{/, 'mux_round.rs 要用 empty_normal_exit 判斷略過')
  // mux 活著就記，不再要求裡面有夥伴（監看與每輪事故處理兩個檔都不准有）
  for (const [name, src] of [['mux_watch.rs', WATCH], ['mux_round.rs', ROUND]]) {
    assert.doesNotMatch(src, /\.filter\(\|_\| !o\.partners\.is_empty\(\)\)/, `${name}：沒有夥伴就不記＝崩潰沒有任何訊號（11-10 事故）`)
  }
  // 同一個 if 區塊（到縮排 20 格的 `}` 為止）裡要有 queue_blind；比原本的「後面 400 字內」更嚴，因為搬家後區塊裡多了幾行紀錄，距離超過 400 字
  assert.match(WATCH, /BlindEvent::Became \{(?:(?!\n {20}\})[\s\S])*?queue_blind\(/, '看不到要排通知')
  assert.match(BLIND, /pub fn queue_blind\(/, 'queue_blind 的定義在 blind_notice.rs')
  assert.match(WATCH, /BlindEvent::Became \{(?:(?!\n {20}\})[\s\S])*?note_both\(&log,/, '看不到要交給注入的記錄函式')
  assert.match(WATCH, /fn note_both\([^)]*\) \{[\s\S]*?\n    log\(line\);\n\}/, 'note_both 要呼叫注入的記錄函式')
  assert.match(WATCH, /fn record\(&self, line: &str\) \{[\s\S]*?\(self\.log\)\(line\);/, '事故行要交給注入的記錄函式')
  assert.match(WATCH, /pub fn ui_log_fn\([\s\S]*?ui_log::append\(/, '電腦版的記錄函式要寫 ui.log')
  assert.match(rd('app/src-tauri/src/lib.rs'), /mux_watch::start\([^;]*ui_log_fn\(/, '電腦版啟動監看要傳寫 ui.log 的函式')
  assert.match(rd('app/src-tauri/src/launch/term/headless.rs'), /mux_watch::start\([^;]*file_log/, '無頭機啟動監看要傳寫 bridge.log 的函式')
})

test('#1253 通知種類 mux_down／mux_blind 在介面通知中心與後台 relay 都有接', () => {
  const notice = rd('app/ui/lib/notice/notice.mjs')
  assert.match(notice, /mux_down: 'stuck'/)
  assert.match(notice, /mux_blind: 'stuck'/)
  const relay = rd('supabase/functions/relay/index.ts')
  assert.match(relay, /action === "mux_down_notice"/)
  // 不寫死 migration 檔名：只要任何一支 migration 定義了「看不到服務」的通知函式就算（檔名會因整理而改）
  const dir = new URL('../migrations/', import.meta.url)
  const defs = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).filter(f => /create\s+(or\s+replace\s+)?function\s+public\.asn_relay_mux_blind_notice\s*\(/i.test(fs.readFileSync(new URL(f, dir), 'utf8')))
  assert.ok(defs.length >= 1, '後台要有 asn_relay_mux_blind_notice 函式（任一支 migration 定義即可）')
  assert.match(relay, /asn_relay_mux_blind_notice/, 'relay 要呼叫它')
})

test('#2863 固定版本檔的 linux_aarch64 表：兩個鍵寫死比對現值；每個鍵都要有 tarball（含 aarch64、不與 x64 同名）、sha256（64 位十六進位）、size（>0）', () => {
  const arm = PINS.linux_aarch64
  assert.ok(arm && typeof arm === 'object' && !Array.isArray(arm), 'wezterm-pins.json 要有 linux_aarch64')
  const x64Names = new Set(Object.values(PINS.linux).map(v => v.tarball))
  for (const [key, v] of Object.entries(arm)) {
    assert.ok(typeof v.tarball === 'string' && v.tarball.includes('aarch64'), `${key}：tarball 檔名要含 aarch64`)
    assert.ok(!x64Names.has(v.tarball), `${key}：tarball 檔名不能與 x64 的相同`)
    assert.match(v.sha256, /^[0-9a-f]{64}$/, `${key}：sha256`)
    assert.ok(Number.isInteger(v.size) && v.size > 0, `${key}：size`)
  }
  // 換 WezTerm 版本時，同一張 PR 要一起更新這裡
  const name = d => `wezterm-20240203-110809-5046fc22-asn.5.${d}.aarch64.tar.xz`
  assert.deepEqual(arm, {
    'ubuntu-22.04': { tarball: name('Ubuntu22.04'), sha256: '7e03be5afee292b57b28e3b30fc5b910dc3a3942ae5b82639b873e44af735d40', size: 15192448 },
    'debian-12': { tarball: name('Debian12'), sha256: 'b132ac12781eb16c71020e2a91a1ff051da9affb20ff5cdcd0bf871b4969c03d', size: 15173872 },
  })
})
