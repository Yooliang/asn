import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, sleep, tmp } from './_helpers.mjs'

test('參考實作 recv.mjs：門鈴全拉抵扣定時 poll，群組鈴只拉群組不抵扣（#4927）', async () => {
  const st = await startFakeRelay({ node: 'cloudx' })
  const d = tmp()
  let child = null
  try {
    install(d)
    st.room('r-poll', ['cloudx'])
    fs.writeFileSync(path.join(d, 'rooms.json'), JSON.stringify({ 'r-poll|cloudx': 0 }))
    const bellFile = path.join(d, 'bell-control.json')
    fs.writeFileSync(path.join(d, 'bell-stub.mjs'), `
import fs from 'node:fs'
const realFetch = globalThis.fetch
globalThis.fetch = (url, opts) => String(url).includes('/link/config.mjs') ? Promise.reject(new Error('stubbed')) : realFetch(url, opts)
let last = ''
globalThis.WebSocket = class {
  constructor() { setTimeout(() => this.onopen?.(), 10) }
  send(text) {
    const m = JSON.parse(text)
    if (m.event !== 'phx_join') return
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ event: 'phx_reply', topic: m.topic, payload: { status: 'ok' } }) }), 10)
    setInterval(() => {
      let cur = ''
      try { cur = fs.readFileSync(process.env.ASN_TEST_BELL_FILE, 'utf8') } catch { return }
      if (!cur || cur === last) return
      last = cur
      const inner = JSON.parse(cur).inner
      this.onmessage?.({ data: JSON.stringify({ event: 'broadcast', payload: { event: 'bell', payload: inner } }) })
    }, 30)
  }
  close() {}
}
`)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_RELAY_ANON_KEY: 'fake-anon', ASN_RECV_POLL_MS: '3000', ASN_TEST_BELL_FILE: bellFile })
    child = spawn(process.execPath, ['--import', pathToFileURL(path.join(d, 'bell-stub.mjs')).href, path.join(d, 'recv.mjs')], { env, stdio: 'ignore', windowsHide: true })
    const count = action => st.reqs.filter(q => q.action === action).length
    const waitFor = async (fn, what) => { for (let i = 0; i < 80 && !fn(); i++) await sleep(100); assert.ok(fn(), what) }
    await waitFor(() => count('inbox') >= 1 && count('room_list') >= 1, '啟動全拉沒跑完')
    await sleep(600)
    const t0 = Date.now()
    let seq = 0
    const ring = inner => fs.writeFileSync(bellFile, JSON.stringify({ seq: ++seq, inner }))

    const inbox0 = count('inbox'), rooms0 = count('room_list')
    await sleep(1200)
    ring({ kind: 'room' })
    await waitFor(() => count('room_list') >= rooms0 + 1, '群組鈴沒拉群組')
    await waitFor(() => count('inbox') >= inbox0 + 1, '群組鈴不抵扣：定時全拉要照原期限拉 inbox')
    const tTimed = Date.now()
    assert.ok(tTimed - t0 < 3400, `定時全拉被群組鈴延後了（${tTimed - t0}ms）`)

    await sleep(1500)
    const inbox1 = count('inbox'), rooms1 = count('room_list')
    ring({ kind: 'mail' })
    await waitFor(() => count('inbox') >= inbox1 + 1 && count('room_list') >= rooms1 + 1, '信鈴沒全拉')
    const tBell = Date.now()
    await sleep(300)
    const inbox2 = count('inbox'), rooms2 = count('room_list')
    const waitOldTick = t0 + 6100 - Date.now()
    if (waitOldTick > 0) await sleep(waitOldTick)
    assert.equal(count('inbox'), inbox2, '門鈴剛全拉完，原定時點不該再拉 inbox')
    assert.equal(count('room_list'), rooms2, '門鈴剛全拉完，原定時點不該再拉群組')
    await waitFor(() => count('inbox') >= inbox2 + 1, '滿一個 pollMs 後定時補拉')
    assert.ok(Date.now() - tBell >= 2500, '定時補拉不能早於門鈴全拉後一個 pollMs 太多')
  } finally { try { child?.kill() } catch {} ; await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})
