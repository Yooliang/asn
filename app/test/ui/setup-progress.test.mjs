// 安裝並登入的常駐進度小窗（todo-next-174 的 E1，#650）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NOTHING_TO_DO, UNSURE, CANCEL_HINT, FIRST_LINE, applyEvent, canCancel, initialView, requestCancel, statusLines } from '../../ui/lib/onboard/setup-progress.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('一開始寫「正在準備」，可取消；開場事件不當成進度行', () => {
  let v = initialView()
  assert.equal(v.title, '正在這台電腦安裝並登入 Claude Code')
  assert.deepEqual(statusLines(v), [FIRST_LINE])
  assert.ok(canCancel(v))
  v = applyEvent(v, { phase: 'starting', text: '正在依你手機的要求安裝並登入 Claude Code' })
  assert.deepEqual(statusLines(v), [FIRST_LINE])
  v = applyEvent(v, { phase: 'installing', text: '正在下載' })
  assert.deepEqual(statusLines(v), ['正在下載'])
})

test('結果：成功、失敗、已取消各一個標題；結果出來後晚到的進度不蓋掉；重裝說明放在備註', () => {
  let v = applyEvent(initialView(), { phase: 'done', ok: true, text: '完成', replaced: '這次是因為原本的 Claude Code 跑不起來才重新安裝的' })
  assert.equal(v.title, '已替這台電腦安裝並登入 Claude Code')
  assert.equal(v.done, true)
  assert.deepEqual(statusLines(v), ['完成', '這次是因為原本的 Claude Code 跑不起來才重新安裝的'])
  assert.equal(applyEvent(v, { phase: 'installing', text: '晚到' }).line, '完成')
  assert.equal(applyEvent(initialView(), { phase: 'done', ok: false, text: 'x' }).title, '這次沒有完成安裝並登入')
  assert.equal(applyEvent(initialView(), { phase: 'done', ok: false, cancelled: true, text: 'x' }).title, '已取消安裝並登入')
  assert.equal(canCancel(v), false)
})

test('新的一輪開始（小窗還開著）：重來事件把舊結果與取消狀態清掉，新的進度顯示得出來、取消鈕回來', () => {
  const old = requestCancel(applyEvent(initialView(), { phase: 'done', ok: true, text: '完成' }))
  assert.equal(old.done, true)
  const fresh = applyEvent(old, { phase: 'reset' })
  assert.deepEqual(fresh, initialView())
  assert.ok(canCancel(fresh))
  assert.equal(applyEvent(fresh, { phase: 'installing', text: '正在下載' }).line, '正在下載')
})

test('標題照實際在做的事寫：在這台按的、手機要求安裝、手機要求重新登入、手機登入 Codex', () => {
  const run = (job, name, ...evs) => [{ phase: 'reset', job, name }, ...evs].reduce(applyEvent, initialView()).title
  const ok = { phase: 'done', ok: true, text: 'x' }, bad = { phase: 'done', ok: false, text: 'x' }, stop = { ...bad, cancelled: true }
  const all = (job, name) => [run(job, name), run(job, name, ok), run(job, name, bad), run(job, name, stop)]
  assert.deepEqual(all('here', ''), ['正在這台電腦安裝並登入 Claude Code', '已替這台電腦安裝並登入 Claude Code', '這次沒有完成安裝並登入', '已取消安裝並登入'])
  assert.deepEqual(all('install', ''), ['正在依你手機的要求安裝並登入 Claude Code', '已替這台電腦安裝並登入 Claude Code', '這次沒有完成安裝並登入', '已取消安裝並登入'])
  assert.deepEqual(all('relogin', ''), ['正在依你手機的要求重新登入 Claude Code', '已替這台電腦重新登入 Claude Code', '這次沒有完成重新登入', '已取消重新登入'])
  assert.deepEqual(all('login', 'Codex'), ['正在依你手機的要求登入 Codex', '已替這台電腦登入 Codex', '這次沒有完成登入', '已取消登入'])
  assert.equal(run('relogin', '', { ...ok, healthy: true }), NOTHING_TO_DO)
  assert.equal(run('install', '', { ...ok, already: true }), NOTHING_TO_DO)
  assert.equal(run('login', 'Grok', { ...ok, unsure: true }), UNSURE, '確認不了的不能說已經登入')
  assert.equal(run('constructor', ''), initialView().title, '不認得的種類照原本的寫')
})

test('小窗開得比事件慢：先拿到的種類與最後一個事件，標題和結果都對；晚到的種類不清掉結果', () => {
  const job = { phase: 'job', job: 'relogin', name: '' }, done = { phase: 'done', ok: true, text: 'Claude Code 2.1.332 已重新登入' }
  const v = [job, done].reduce(applyEvent, initialView())
  assert.deepEqual([v.title, v.line, v.done], ['已替這台電腦重新登入 Claude Code', 'Claude Code 2.1.332 已重新登入', true])
  const late = [done, job].reduce(applyEvent, initialView())
  assert.deepEqual([late.title, late.line, late.done], [v.title, v.line, true])
})

test('取消：只記下要求，畫面照實說「這一步做完才停」；只能按一次；做完後不再改', () => {
  const v = requestCancel(initialView())
  assert.equal(canCancel(v), false)
  assert.ok(statusLines(v).includes(CANCEL_HINT))
  const d = applyEvent(v, { phase: 'done', ok: false, cancelled: true, text: '已取消' })
  assert.ok(!statusLines(d).includes(CANCEL_HINT))
  assert.equal(requestCancel(d), d)
})

test('壞輸入不會炸，控制字元被清掉', () => {
  const v = initialView()
  for (const e of [null, undefined, 5, 'x']) assert.deepEqual(applyEvent(v, e), v)
  assert.equal(applyEvent(v, { phase: 'x', text: 'a\u0000b\nc' }).line, 'a b c')
})

test('接線守門：小窗頁聽兩種事件、先要快照、取消走既有指令；Rust 端不搶焦點不進工作列、結束會關', () => {
  const js = read('ui/pages/setup-progress/setup-progress.js'), html = read('ui/pages/setup-progress/setup-progress.html')
  assert.match(read('ui/lib/core/tauri.mjs'), /invoke\('setup_progress_snapshot'\)/)   // 指令名在出口
  assert.match(read('ui/lib/core/tauri.mjs'), /invoke\('agent_setup_cancel'\)/)
  const wins = read('src-tauri/src/shell/wins.rs'), lib = srcModule('lib.rs')
  // 只看小窗那個函式（提示視窗也有同樣的設定，不能被它們蓋過去）
  const open = wins.slice(wins.indexOf('pub fn open_setup_progress'), wins.indexOf('pub fn close_setup_progress'))
  assert.ok(open.length > 100)
  for (const k of ['.focusable(false)', '.focused(false)', '.skip_taskbar(true)', '.always_on_top(true)']) assert.ok(open.includes(k), k)
  assert.match(lib, /wins::open_setup_progress\(&handle, wins::Job::Install\)/)
  assert.match(lib, /wins::open_setup_progress\(&handle, wins::Job::Relogin\)/)
  assert.match(lib, /wins::open_setup_progress\(&handle, wins::Job::Login\(name\.to_string\(\)\)\)/)
  assert.match(lib, /wins::open_setup_progress\(&handle, wins::Job::Here\)/)
  assert.match(lib, /"unsure": matches!\(outcome, agent_setup::device_login::Outcome::Unconfirmed\(_\)\)/)
  assert.match(lib, /wins::close_setup_progress\(&handle, round\)/, '自動關窗要帶自己那一輪的編號')
  const run = lib.slice(lib.indexOf('async fn run_remote_setup'), lib.indexOf('async fn agent_setup_start'))
  assert.match(run, /Err\(e\) => \{[\s\S]{0,200}沒有開始安裝[\s\S]{0,80}return;/)
  assert.ok(run.indexOf('is_busy()') > 0 && run.indexOf('is_busy()') < run.indexOf('open_setup_progress'), '先看有沒有在跑，再開小窗')
  assert.ok(run.indexOf('open_setup_progress') < run.indexOf('start_claude'), '小窗開成功才開始安裝')
  assert.match(lib, /wins::setup_progress_snapshot/)
  assert.match(read('test/smoke/smoke-scenarios.mjs'), /setup-progress\.html/)
  // 畫面文字是人話：不出現檔名、網址、授權碼
  assert.doesNotMatch(read('ui/lib/onboard/setup-progress.mjs'), /claude\.exe|https?:\/\//)
})
