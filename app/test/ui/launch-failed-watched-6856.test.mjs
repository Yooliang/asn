import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { FAIL_PREFIX } from '../../ui/lib/mobile/mobile-launch.mjs'
import { isFinalLaunch, withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { resolveTyped } from '../../ui/lib/partner-id.mjs'

const ID = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'

function pageFunction(head) {
  const src = fs.readFileSync(new URL('../../ui/pages/list/ads-terms.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const from = src.indexOf(head), to = src.indexOf('\n}\n', from)
  assert.ok(from >= 0 && to > from, `找不到 ${head}`)
  return src.slice(from, to + 2)
}

async function follow(row, { open = true } = {}) {
  const track = { id: ID, node: 'Q', name: '小格', model: '', canCancel: true, pendingId: 'pending:Q:1' }
  const other = { id: 'pending:Q:2', launchId: OTHER, node: 'Q', agent: '小格' }
  const partnerDlg = { open, node: 'Q', name: '小格', progress: { id: ID, vphase: 'opening', text: '那台設備正在啟動…', stuck: '', stopped: false, reached: 4, canCancel: true, cancelling: false } }
  const launchTrack = { value: [track] }
  const launchPending = { value: [{ id: 'pending:Q:1', launchId: ID, node: 'Q', agent: '小格' }, other] }
  let polls = 0, done
  const finished = new Promise(r => { done = r })
  const deps = {
    partnerDlg, launchTrack, launchPending, withReached, isFinalLaunch, resolveTyped,
    trackLaunch: (t, o) => { const alive = o.alive; const p = trackLaunch(t, { ...o, alive: () => alive() && polls < 3, sleep: async () => {} }); void p.then(done); return p },
    friends: { value: [] }, remoteLaunchers: { value: {} }, launchUnseen: { started() {}, gaveUp() {} },
    core: { refreshRoster: async () => {}, friends: new Map() },
  }
  const run = new Function(...Object.keys(deps), `let followSeq = 0\nlet paintSeq = 0\n${pageFunction('function dropCancelledLaunch(')}\n${pageFunction('function followPartnerLaunch(')}\nreturn followPartnerLaunch`)(...Object.values(deps))
  run(track, { launchers: async () => { polls++; return { launches: [{ id: ID, ...row }] } } })
  await finished
  return { partnerDlg, tracks: launchTrack.value.map(t => t.id), rows: launchPending.value.map(p => p.id) }
}

test('#6856 看著進度框時收到開啟失敗：那一列收掉，框裡的原因留著，同名的另一列不動', async () => {
  const { partnerDlg, tracks, rows } = await follow({ status: 'failed', detail: '找不到資料夾' })
  assert.deepEqual([partnerDlg.open, partnerDlg.progress.vphase, partnerDlg.progress.text], [true, 'failed', `${FAIL_PREFIX}找不到資料夾`])
  assert.deepEqual(tracks, [])
  assert.deepEqual(rows, ['pending:Q:2'])
})

test('#6856 框已經關掉時收到開啟失敗：追蹤留給背景輪詢，由它收列並跳一次提示', async () => {
  const { tracks, rows } = await follow({ status: 'failed', detail: '找不到資料夾' }, { open: false })
  assert.deepEqual(tracks, [ID])
  assert.deepEqual(rows, ['pending:Q:1', 'pending:Q:2'])
})

test('#6856 還沒有結果或只是等不到回報：列不動', async () => {
  for (const status of ['taken', 'unconfirmed', 'ok']) {
    const { tracks, rows } = await follow({ status })
    assert.deepEqual(tracks, [ID], status)
    assert.deepEqual(rows, ['pending:Q:1', 'pending:Q:2'], status)
  }
})
