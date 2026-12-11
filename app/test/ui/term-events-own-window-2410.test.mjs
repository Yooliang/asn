import test from 'node:test'
import assert from 'node:assert/strict'
import { makeHost, setHost, host } from '../../ui/lib/core/host.mjs'
import { createWindowHub } from '../../ui/lib/core/tauri.mjs'
import { RUST_EVENTS } from '../../ui/lib/core/rust-events.mjs'

const OWN = Object.keys(RUST_EVENTS).filter(k => RUST_EVENTS[k].scope === 'window')

function tauriBus() {
  const listeners = []
  const add = (boundTo, evt, handler) => {
    const row = { boundTo, evt, handler }
    listeners.push(row)
    return Promise.resolve(() => listeners.splice(listeners.indexOf(row), 1))
  }
  const reaches = (row, sentTo) => sentTo === null || row.boundTo === null || row.boundTo === sentTo
  const deliver = (evt, payload, sentTo) => {
    for (const row of listeners.filter(r => r.evt === evt && reaches(r, sentTo))) row.handler({ event: evt, payload })
  }
  return {
    emit: (evt, payload) => deliver(evt, payload, null),
    emitTo: (label, evt, payload) => deliver(evt, payload, label),
    rawFor: label => ({
      core: { invoke: async () => null },
      event: { listen: (evt, h) => add(null, evt, h), emit: async () => {}, emitTo: async () => {} },
      webviewWindow: { getCurrentWebviewWindow: () => ({ listen: (evt, h) => add(label, evt, h) }) },
    }),
  }
}

async function openWindow(bus, label, events) {
  setHost(makeHost(bus.rawFor(label)))
  const hub = createWindowHub()
  const got = Object.fromEntries(events.map(e => [e, 0]))
  for (const e of events) hub.subscribe(e, () => { got[e]++ })
  await hub.readyFor(events)
  return got
}

const restore = (t, original = host) => t.after(() => setHost(original))

test('兩個視窗各開終端：送給乙視窗的事件，甲視窗收到 0 件', async t => {
  restore(t)
  const bus = tauriBus()
  const a = await openWindow(bus, 'chat-a', OWN)
  const b = await openWindow(bus, 'chat-b', OWN)
  for (const evt of OWN) bus.emitTo('chat-b', evt, { view_id: 2 })
  assert.deepEqual(a, Object.fromEntries(OWN.map(e => [e, 0])))
  assert.deepEqual(b, Object.fromEntries(OWN.map(e => [e, 1])))
})

test('廣播類事件照舊每個視窗都收到', async t => {
  restore(t)
  const bus = tauriBus()
  const events = ['relay-bell', 'term-being-viewed', 'asn:state']
  const a = await openWindow(bus, 'chat-a', events)
  const b = await openWindow(bus, 'chat-b', events)
  bus.emit('relay-bell', { kind: 'mail' })
  bus.emit('term-being-viewed', [])
  bus.emit('asn:state', {})
  assert.deepEqual(a, { 'relay-bell': 1, 'term-being-viewed': 1, 'asn:state': 1 })
  assert.deepEqual(b, { 'relay-bell': 1, 'term-being-viewed': 1, 'asn:state': 1 })
})

test('主機沒有視窗物件時退回一般監聽', async () => {
  const seen = []
  const h = makeHost({ event: { listen: async (evt, fn) => { fn({ payload: 7 }); return () => {} } } })
  await h.listenOwn('term-view-frame', v => seen.push(v))
  assert.deepEqual(seen, [7])
})
