import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { nextTick, ref, watch } from 'vue'
import * as Vue from 'vue'
globalThis.Vue = Vue
const { createDrafts, draftsOf, shareDrafts } = await import('../../ui/lib/chat/draft-store.mjs')
const { carryDraft, mineViewVia } = await import('../../ui/lib/chat/split-chat.mjs')
const { createEventHub } = await import('../../ui/lib/core/event-hub.mjs')

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const sleep = ms => new Promise(r => setTimeout(r, ms))

function world() {
  const ears = [], sent = [], list = createDrafts()
  const say = (evt, payload) => { sent.push([evt, payload]); for (const [heard, fn] of [...ears]) if (heard === evt) fn(structuredClone(payload)) }
  const windowHub = () => createEventHub({ listen: async (n, fn) => { const e = [n, fn]; ears.push(e); return () => ears.splice(ears.indexOf(e), 1) } })
  const mine = ref({ Q: true })
  const emit = (evt, c) => {
    sent.push([evt, c])
    if (c.op === 'draft') { if (c.key) list.write(c.key, c.text) }
    else if (c.op === 'draft-ask') say('asn:draft', { key: c.key, text: list.read(c.key) })
    else if (c.op === 'mine-view') say('asn:mine-view', { node: c.node, ok: mine.value[c.node] === true })
  }
  const open = friend => {
    const drafts = createDrafts(), f = ref(friend)
    carryDraft({ drafts, friend: () => f.value, hub: windowHub(), emit, watch, wait: 5 })
    return { drafts, f }
  }
  return { list, sent, emit, windowHub, open }
}
const 甲 = { id: 'P/a', partnerId: 'p_aaaaaaaaaaaaaaaaaaaa' }
const KEY = 甲.partnerId

test('#7551 關掉對話視窗再打開，打到一半的字還在；送出之後再打開是空的', async () => {
  const w = world(), one = w.open(甲)
  await sleep(5)
  one.drafts.write(KEY, '打到一半')
  await sleep(20)
  const two = w.open(甲)
  await sleep(10)
  assert.equal(two.drafts.read(KEY), '打到一半')
  two.drafts.write(KEY, '')
  await nextTick()
  assert.equal(w.list.read(KEY), '', '清空馬上記，不等')
  const three = w.open(甲)
  await sleep(10)
  assert.equal(three.drafts.read(KEY), '')
})

test('#7551 名單還沒到時先不問；人已經開始打字，還回來的舊字不蓋掉', async () => {
  const w = world()
  w.list.write(KEY, '舊的')
  const win = w.open(null)
  await sleep(10)
  assert.equal(w.sent.length, 0)
  win.drafts.write(KEY, '新打的')
  win.f.value = 甲
  await sleep(20)
  assert.equal(win.drafts.read(KEY), '新打的')
  assert.equal(w.list.read(KEY), '新打的')
})

test('#7551 名單每次更新都換一份夥伴資料，草稿沒變就不重送', async () => {
  const w = world(), win = w.open(甲)
  await sleep(10)
  const before = w.sent.length
  for (let i = 0; i < 5; i++) { win.f.value = { ...甲 }; await nextTick() }
  await sleep(20)
  assert.equal(w.sent.length, before)
})

test('#7551 合併模式的對話窗格用名單視窗那一份草稿，切換兩種模式不會掉', () => {
  const app = {}, shared = createDrafts()
  shareDrafts(app, shared)
  assert.equal(draftsOf(app), shared)
  assert.notEqual(draftsOf({}), shared)
  assert.match(read('pages/list/list.js'), /shareDrafts\(app, paneDrafts\)/)
})

test('#7551 看別台終端：先問名單視窗是不是本人的設備，問不到當不知道', async () => {
  const w = world()
  const api = mineViewVia({ api: { start: () => 1 }, hub: w.windowHub(), emit: w.emit, wait: 20 })
  assert.equal(await api.available('Q'), true)
  assert.equal(await api.available('X'), false)
  assert.equal(api.start(), 1)
  const [x, q] = await Promise.all([api.available('X'), api.available('Q')])
  assert.deepEqual([x, q], [false, true], '同時問兩台，各拿各的答案')
  assert.equal(await mineViewVia({ api: {}, hub: w.windowHub(), emit: () => {}, wait: 20 }).available('Q'), null)
  assert.equal(mineViewVia({ api: null, hub: w.windowHub(), emit: w.emit }), null)
})

test('#7551 分開的對話視窗接上看別台終端、打字、別台 pi 模型與換班接手；名單視窗照本人設備那一條回答', () => {
  const html = read('pages/chat/chat.html')
  for (const p of [':remote-view-api="remoteViewApi"', ':remote-input-api="remoteInputApi"', ':pi-models-for="piModelsFor"', ':handover="handover"', ':handover-busy="handoverBusy"']) assert.ok(html.includes(p), p)
  const open = read('pages/list/chat-open.mjs')
  assert.match(open, /c\.op === 'mine-view'\) emit\('asn:mine-view', \{ node: c\.node, ok: await mineViewApi\.available\(c\.node\)/)
  const rust = fs.readFileSync(new URL('../../src-tauri/src/lib/view_poller.rs', import.meta.url), 'utf8')
  assert.match(rust, /WindowEvent::Destroyed = ev \{ open\.set\(&viewing, view_remote::Want::Ended\); \}/, '對話視窗關掉就結束觀看')
})
