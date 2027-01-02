import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isRustTestFile, rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = new URL('../../src-tauri/src/', import.meta.url)
const ONLY_TESTS = /(^|\/)(golden|term_live_\w+|term_restart_real|test_tree|test_guard)\.rs$|(^|\/)(\w+_)?tests?\//
const sources = Object.fromEntries(fs.readdirSync(SRC, { recursive: true }).map(f => f.replaceAll('\\', '/'))
  .filter(f => f.endsWith('.rs') && !isRustTestFile(f.split('/').at(-1)) && !ONLY_TESTS.test(f))
  .map(f => [f, rustProd(fs.readFileSync(new URL(f, SRC), 'utf8').replace(/\r\n/g, '\n')).replace(/^\s*\/\/.*$/gm, '')]))

const READERS = [
  /(?<!fn )\bread_every_session(?:_with)?\(/g,
  /(?<!fn )\bread_every_window\(/g,
  /(?<!fn )\bevery_live\(/g,
  /\.every_partner_row\(|\bterm::every_partner_row\b/g,
  /(?<!fn )\b(?:read_all_session_files|all_session_files|live_claude_sessions)\(/g,
  /\bclaude_dirs::(?:records\(|record_of\(|session_dirs\(\)\.iter)/g,
  /\bself_windows::read_all\(/g,
  /(?<!fn )\bsystem_table\(/g,
]
const SEES_ALL = {
  'bridge/core/roster_upload.rs': ['別人的狀態檔不能清；掃到的程序由 scan_excluding 篩', 2],
  'bridge/engines/pi.rs': ['共用入口', 1],
  'vendors/pi/pi_control.rs': ['撞名', 1],
  'bridge/launcher/late.rs': ['對話是不是還開著', 1],
  'bridge/launcher/open_titles.rs': ['撞名', 1],
  'bridge/mod/start_run.rs': ['撞名', 1],
  'bridge/partner_ops/engine_ops.rs': ['同一段對話的別扇視窗', 1],
  'bridge/partner_ops/reopen_retry.rs': ['對話是不是還開著', 1],
  'bridge/partner_ops/resume_ops.rs': ['對話是不是還開著、撞名', 1],
  'bridge/partner_ops/takeover.rs': ['撞名', 1],
  'bridge/partner_ops/typed_name.rs': ['撞名', 2],
  'bridge/procscan.rs': ['由 scan_excluding 篩', 2],
  'bridge/roster.rs': ['共用入口；已經選好的那個程序的紀錄', 4],
  'cli/caller.rs': ['視窗裡自己問自己', 1],
  'launch/auto_resume.rs': ['對話是不是還開著', 1],
  'launch/awaiting.rs': ['撞名；有沒有紀錄檔', 5],
  'launch/console.rs': ['共用入口', 2],
  'launch/stuck_resume.rs': ['對話是不是還開著', 4],
  'vendors/claude/claude_switch.rs': ['已經選好的那個程序的紀錄', 1],
  'launch/taskmgr.rs': ['有沒有紀錄檔；掃到的程序由 scan_excluding 篩', 2],
  'launch/term.rs': ['視窗上線了沒、對話現在的名字', 2],
  'launch/term/facade.rs': ['撞名', 1],
  'launch/term_ident.rs': ['認程序', 1],
  'mailroom/self_windows.rs': ['共用入口、撞名', 4],
  'vendors/claude/claude_resume_name.rs': ['撞名', 1],
}
const ROWS = /\b(?:sessions|parked)\s*\.iter(?:_mut)?\(\)|\bin &(?:mut )?\w+\.(?:sessions|parked)\b/g
const ALL_ROWS = {
  'launch/term.rs': 2,
  'launch/term/helpers.rs': 1,
  'launch/term/lookup.rs': 2,
  'launch/term/mux_ops.rs': 7,
  'launch/term/open.rs': 3,
  'launch/term/owner.rs': 4,
  'launch/term/peek.rs': 1,
  'launch/term/screen_actions.rs': 6,
  'launch/term/setup.rs': 1,
  'launch/term/status.rs': 7,
  'launch/term/store_ops.rs': 3,
  'launch/term/talk_moved.rs': 2,
  'launch/term_ident.rs': 16,
  'launch/term_reclaim.rs': 5,
  'launch/term_state.rs': 3,
}

const uses = text => READERS.reduce((n, re) => n + (text.match(re) ?? []).length, 0)
const count = hits => Object.fromEntries(Object.entries(sources).map(([f, text]) => [f, hits(f, text)]).filter(([, n]) => n))

test('讀這台電腦所有視窗的那幾支，只准登記過的地方用', () => {
  const allowed = Object.fromEntries(Object.entries(SEES_ALL).map(([f, [, n]]) => [f, n]))
  assert.deepEqual(count((_, text) => uses(text)), allowed, '要列視窗或動視窗，改用 read_sessions_with、read_windows、live、partner_rows（只有現在登入的人開的）；真的要看全部才登記，寫明用途')
})

test('終端服務裡要列視窗就用 own_rows，直接數整張表的只准現有這些', () => {
  assert.deepEqual(count((f, text) => /^launch\/term[._/]/.test(f) ? (text.match(ROWS) ?? []).length : 0), ALL_ROWS)
})

test('共用入口真的篩過', () => {
  const body = (f, from) => sources[f].split(from)[1].split('\n}')[0]
  assert.match(body('bridge/roster.rs', 'pub fn read_sessions_with('), /own_windows::keep_windows\(&mut list\)/)
  assert.match(body('launch/console.rs', 'pub(crate) fn read_sessions('), /own_windows::keep_records\(&mut list\)/)
  assert.match(body('bridge/engines/pi.rs', 'pub fn read_windows('), /own_windows::keep_windows\(&mut list\)/)
  assert.match(body('bridge/engines/mod.rs', 'pub fn windows(&self)'), /own_windows::keep_windows\(&mut list\)/)
  assert.match(sources['bridge/engines/codex.rs'], /wins\.retain\([^\n]*own_windows::is_own\([\s\S]*let mut best/, '同名只留一個之前先拿掉別人的')
  assert.match(body('bridge/procscan.rs', 'pub fn scan_excluding('), /own_windows::keep_agents\(&mut out\)/)
  assert.match(body('mailroom/self_windows.rs', 'pub fn live('), /own_windows::is_own\(/)
  assert.match(body('launch/console.rs', 'pub(crate) fn stranded_partners('), /own_windows::is_own\(/)
  assert.match(body('launch/term/facade.rs', 'pub fn set_global('), /own_windows::install\([\s\S]*is_own_window\(/)
  assert.match(sources['launch/term/watch.rs'], /set_login_with\(owner::login_node\(\)\);\s*if crate::bridge::own_windows::wanted\(\) \{\s*svc\.keep_only_own\(/)
})

test('故意繞過共用入口的寫法都抓得到', () => {
  for (const line of ['roster::read_every_session_with(&d, |_, _| true, 0, "")', 'console::read_every_session(&d)', 'pi::read_every_window(&d, now, alive)', 'self_windows::every_live(&d, &s)', 'terms.every_partner_row()', 'stuck_resume::all_session_files()', 'crate::claude_dirs::records(&d)', 'for d in crate::claude_dirs::session_dirs().iter()', 'procscan::system_table()', 'self_windows::read_all(&d)']) assert.equal(uses(line), 1, line)
  assert.equal(uses('pub fn read_every_window(dir: &Path) {}'), 0)
  assert.equal('for s in &g.sessions {'.match(ROWS).length, 1)
  assert.equal('g.sessions\n            .iter()'.match(ROWS).length, 1)
})
