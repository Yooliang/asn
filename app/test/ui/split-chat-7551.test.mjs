import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { mineViewVia } from '../../ui/lib/chat/split-chat.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

function listWindow() {
  const ears = [], mine = { Q: true }
  const windowHub = () => createEventHub({ listen: async (n, fn) => { const e = [n, fn]; ears.push(e); return () => ears.splice(ears.indexOf(e), 1) } })
  const emit = (_evt, c) => { for (const [heard, fn] of [...ears]) if (heard === 'asn:mine-view') fn({ node: c.node, ok: mine[c.node] === true }) }
  return { windowHub, emit }
}

test('#7551 看別台終端：先問名單視窗是不是本人的設備，問不到當不知道', async () => {
  const w = listWindow()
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
