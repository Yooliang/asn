import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBannerHost, AsnBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { createNotify, pageResult, registerSink } from '../../ui/lib/notice/notify.mjs'
import { ACK_ACTION, MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { COPIED_TEXT, COPY_FAILED_TEXT, copyOut } from '../../ui/lib/chat/copy-actions.mjs'
import { toastDuration } from '../../ui/lib/core/ui-kit.mjs'
import { createNoticeDStore } from '../../ui/lib/notice/notice-d-store.mjs'
import { mountComponent } from '../helpers/render.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = p => fs.readFileSync(path.join(UI, p), 'utf8').replace(/\r\n/g, '\n')
const row = key => MESSAGES.find(r => r.key === key)

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const { name: entry } = e
    if (entry === 'vendor' || entry === 'node_modules') continue
    const p = path.join(dir, entry)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(mjs|js|html|css)$/.test(entry)) out.push(p)
  }
  return out
}

const withHost = (over = {}) => {
  const host = createBannerHost({ log: () => {}, ...over })
  const n = createNotify({ sinks: { A: bannerSink(host) }, log: () => {} })
  return { host, n }
}

test('#4364 頁面失敗：位置 A 頂端橫幅，附「知道了」，按了就撤掉；文字是呼叫端給的白話', () => {
  const { host, n } = withHost()
  const r = n.notify('page_failed', { text: '最多只能釘選 50 個對話，請先取消一些再釘選。' })
  assert.deepEqual(r.shown, ['A'])
  const cur = host.current()
  assert.equal(cur.text, '最多只能釘選 50 個對話，請先取消一些再釘選。')
  assert.equal(cur.action, ACK_ACTION)
  assert.equal(cur.kind, 'warn')
  assert.equal(host.act('page_failed'), true)
  assert.equal(host.current(), null)
})

test('#4364 複製失敗落到頂端橫幅：按「知道了」真的撤掉，撤回也找得到（登記與撤回用同一個名字）', () => {
  const { host, n } = withHost()
  n.notify('copy_failed')
  assert.equal(host.current().text, COPY_FAILED_TEXT)
  assert.equal(host.act(host.current().key), true)
  assert.equal(host.current(), null, '按了「知道了」要消失')
  n.notify('copy_failed')
  n.withdraw('copy_failed')
  assert.equal(host.current(), null, '撤回要找得到同一則')
})

test('#4364 頁面失敗的橫幅真的掛得出來：文字、「知道了」、關閉鈕，按「知道了」就消失', async () => {
  const { host, n } = withHost()
  const m = mountComponent(AsnBannerHost, { host })
  try {
    n.notify('page_failed', { text: '封存沒有成功' })
    await m.nextTick()
    assert.match(m.container.textContent, /封存沒有成功/)
    const btns = m.findAll('button')
    assert.deepEqual(btns.map(b => b.textContent.trim()), [ACK_ACTION, '關閉'])
    await m.trigger(btns[0], 'click')
    await m.nextTick()
    assert.equal(m.findAll('button').length, 0)
  } finally { m.unmount() }
})

test('#4364 這幾列沒有第二條路：頁面失敗只走位置 A；複製失敗先看對話底部、看不到才走 A；複製成功只在底部', () => {
  assert.deepEqual(row('page_failed').place, ['A'])
  assert.deepEqual(row('copy_failed').place, ['C', 'A'])
  assert.deepEqual(row('copy_done').place, ['C'])
  assert.equal(row('page_failed').action, ACK_ACTION)
  assert.equal(row('copy_failed').action, ACK_ACTION)
  assert.equal(row('copy_done').text, COPIED_TEXT)
  assert.equal(row('copy_failed').text, COPY_FAILED_TEXT)
  const { host, n } = withHost()
  n.notify('copy_failed')
  assert.equal(host.current().text, COPY_FAILED_TEXT)
  host.withdraw('copy')
  const none = n.notify('copy_done')
  assert.deepEqual(none.shown, [], '沒有對話底部的頁面不說「已複製」')
  assert.equal(host.current(), null)
})

test('#4364 pageResult：失敗走 page_failed，成功不說（只寫 log）', () => {
  const seen = []
  const off = registerSink('A', { visible: () => true, show: m => seen.push([m.key, m.text]), withdraw: () => {} })
  const logs = []
  const info = console.info
  console.info = (...a) => logs.push(a.join(' '))
  try {
    assert.equal(pageResult('改名好了', 'ok').ok, true)
    assert.deepEqual(seen, [], '成功不跳提示')
    assert.ok(logs.some(l => l.includes('改名好了')), '成功寫進 log')
    pageResult('名字沒換成功', 'fail')
    assert.deepEqual(seen, [['page_failed', '名字沒換成功']])
    pageResult('沒給種類也當成功')
    assert.equal(seen.length, 1)
  } finally { console.info = info; off() }
})

test('#4364 copyOut：成功說 copy_done、失敗說 copy_failed 並寫 log', async () => {
  const said = []
  const logs = []
  assert.equal(await copyOut('甲', { copy: async () => {}, tell: k => said.push(k) }), true)
  assert.equal(await copyOut('乙', { copy: async () => { throw new Error('denied') }, tell: k => said.push(k), log: (...a) => logs.push(a) }), false)
  assert.deepEqual(said, ['copy_done', 'copy_failed'])
  assert.equal(logs.length, 1)
})

test('#4364 橫幅宿主：給了動作文字卻沒給動作，不顯示並寫 log', () => {
  const logs = []
  const host = createBannerHost({ log: (...a) => logs.push(a.join(' ')) })
  assert.equal(host.show({ key: 'a', text: '有動作字', level: 'info', action: '重試' }), false)
  assert.equal(host.current(), null)
  assert.ok(logs.some(l => l.includes('a')))
  assert.equal(host.show({ key: 'a', text: '有動作字', level: 'info', action: '重試', onAction: () => {} }), true)
})

test('#4364 唯一出口守門：ui 底下沒有舊的結果提示（showResult、AsnToast、asn-toast、toast 錨點、自己的 toast ref）', () => {
  const bad = []
  for (const f of walk(UI)) {
    const rel = path.relative(UI, f).split(path.sep).join('/')
    const src = fs.readFileSync(f, 'utf8')
    for (const re of [/\bshowResult\b/, /\bAsnToast\b/, /<asn-toast\b/, /data-toast-(anchor|edge)/, /\bm-toast\b/, /\.asn-toast\b/, /\b(?:const|let|var)\s+toast\s*=\s*ref\(/]) {
      if (re.test(src)) bad.push(`${rel}: ${re}`)
    }
  }
  assert.deepEqual(bad, [], '頁面層級的失敗走 notify("page_failed")，不另寫一套')
})

test('#4364 要說 page_failed 的頁面都有頂端橫幅：名單、對話、手機各掛一個宿主並註冊', () => {
  for (const page of ['list', 'chat', 'm']) {
    const html = read(`pages/${page}/${page}.html`)
    assert.equal((html.match(/<asn-banner-host><\/asn-banner-host>/g) || []).length, 1, `${page} 掛一個宿主`)
    assert.match(read(`pages/${page}/${page}.js`), /installBanner\(app\)/, `${page} 要註冊`)
  }
})

test('#4364 失敗的呼叫點都改成 page_failed（附白話文字），成功不再說', () => {
  assert.match(read('pages/list/startup-prefs.mjs'), /else notify\('page_failed', \{ text: r\.text \}\)/, '電腦釘選滿')
  assert.match(read('pages/m/use-chats.mjs'), /else notify\('page_failed', \{ text: r\.text \}\)/, '手機釘選滿')
  assert.match(read('pages/list/buddy-menu.mjs'), /if \(!r\.ok\) notify\('page_failed', \{ text: archiveResultText\(f, r\) \}\)/, '電腦封存失敗')
  assert.match(read('pages/m/use-peers-settings.mjs'), /notify\('page_failed', \{ text: cloudSt\.msg \}\)/, '手機離開後清不掉的金鑰')
  assert.match(read('lib/partner/partner-ops-ui.mjs'), /notify\('page_failed', \{ text: name \? `\$\{name\}：\$\{b\.text\}` : b\.text \}\)/, '夥伴操作失敗（不在底部那一條時）')
  assert.match(read('pages/list/core-roster.mjs'), /show: \(kind, text\) => pageResult\(text, kind\)/, '本機確認的結果')
  for (const f of ['pages/list/list.js', 'pages/list/launch-state.mjs', 'pages/m/boot.mjs', 'pages/m/use-account-switch.mjs', 'pages/m/use-peers-settings.mjs']) assert.match(read(f), /pageResult/, f)
})

test('#4364 失敗要說多久：失敗 6 秒起，依字數延長、上限 12 秒；成功 4 秒；字數用 [...text].length', () => {
  for (const n of [0, 1, 30, 31, 80, 500]) assert.equal(toastDuration('ok', '字'.repeat(n)), 4000, `ok ${n} 字`)
  const fail = n => toastDuration('fail', '字'.repeat(n))
  assert.deepEqual([0, 30, 31, 40, 80, 200].map(fail), [6000, 6000, 7000, 7000, 11000, 12000])
  assert.equal(toastDuration('fail', '😀'.repeat(31)), 7000)
  assert.equal(toastDuration('weird', '字'.repeat(80)), 11000)
  assert.equal(toastDuration('fail', undefined), 6000)
})

test('#4364 夥伴操作：成功不再另外跳提示；失敗且不在底部那一條時，說一次 page_failed', async () => {
  const { createOpRunner } = await import('../../ui/lib/partner/partner-ops-ui.mjs')
  const seen = []
  const off = registerSink('A', { visible: () => true, show: m => seen.push(m.text), withdraw: () => {} })
  const friend = { id: 'T/小文', nick: '小文', agent: '小文' }
  const run = view => async (api, f, op, input, h) => { h.onUpdate({ phase: 'working', done: false, text: '處理中…' }); return view }
  try {
    await createOpRunner({ api: {}, state: { runs: {} }, run: run({ phase: 'done', done: true, text: '已移除' }), setTimer: () => 0, clearTimer: () => {} }).start(friend, 'remove', {})
    assert.deepEqual(seen, [])
    await createOpRunner({ api: {}, state: { runs: {} }, run: run({ phase: 'failed', done: true, text: '沒有成功：不行' }), setTimer: () => 0, clearTimer: () => {} }).start(friend, 'close', {})
    assert.equal(seen.length, 1)
    assert.match(seen[0], /^小文：沒有成功/)
  } finally { off() }
})

test('#4364 通知分頁存不進本機：用 setLocal 的回傳值判斷，回 false 就把這一句寫進 log，畫面上的清單照樣更新', () => {
  const logs = []
  const warn = console.warn
  console.warn = () => {}
  try {
    const store = createNoticeDStore({ storage: { getItem: () => null, setItem: () => { throw new Error('quota') }, removeItem: () => {} }, log: (...a) => logs.push(a.join(' ')), watchStorage: () => () => {} })
    store.sink.write({ dkey: 'k', key: 'page_failed', text: '甲', level: 'warn', priority: 50, friendId: '', at: Date.now() })
    assert.ok(logs.some(l => l.includes('存不進本機')), logs.join('|'))
    assert.equal(store.st.list.length, 1)
  } finally { console.warn = warn }
})
