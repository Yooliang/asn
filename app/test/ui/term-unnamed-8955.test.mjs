import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { launchProgressView, termUnnamed } from '../../ui/lib/mobile/mobile-launch.mjs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { dialogWatching, isFinalLaunch, launchStage, withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { applyLaunchStuck } from '../../ui/lib/partner/partner.mjs'
import { collectLaunchFailures, collectLaunchModelUsed } from '../../ui/lib/partner/partner-launch-notify.mjs'
import { resolveTyped } from '../../ui/lib/partner-id.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const TABLE = JSON.parse(read('../../../shared/i18n/zh-Hant.json'))
const DETAIL = `${TABLE['launch.term_opened'].replace('{name}', '小格')}${TABLE['launch.term_unnamed_note']}`
const TITLE = TABLE['launch.term_unnamed_title']
const ID = '11111111-1111-1111-1111-111111111111'
const ROW = { id: ID, status: 'ok', detail: DETAIL }

function pageFunction(file, head) {
  const src = read(file)
  const from = src.indexOf(head), to = src.indexOf('\n}\n', from)
  assert.ok(from >= 0 && to > from, `找不到 ${head}`)
  return src.slice(from, to + 2)
}

test('#8955 那台回報開了但分頁沒改名：畫面照實說，不說失敗、不給再試一次', () => {
  const v = launchProgressView(ROW, false, '小格')
  assert.deepEqual(v, { phase: 'unnamed', text: DETAIL })
  const stage = launchStage({ progress: withReached(null, { vphase: v.phase, text: v.text, stopped: false }) })
  assert.deepEqual([stage.title, stage.why, stage.actions], [TITLE, DETAIL, ['roster', 'close']])
  assert.equal(isFinalLaunch(v.phase), true)
  assert.equal(launchProgressView({ status: 'ok', detail: '小格 已在 asn終端開啟' }, false, '小格').phase, 'waiting')
  assert.equal(termUnnamed({ status: 'failed', detail: DETAIL }), false)
})

test('#8955 追蹤收到沒改名就停在那句話，不再蓋成「還沒看到新視窗」', async () => {
  const seen = []
  let polls = 0
  const out = await trackLaunch({ id: ID, node: 'Q', name: '小格' }, {
    api: { launchers: async () => { polls++; return { launches: [ROW] } } }, friends: () => [], launcherOf: () => undefined,
    refreshRoster: async () => {}, onUpdate: v => seen.push(v), alive: () => polls < 3, sleep: async () => {},
  })
  assert.deepEqual([out, polls, seen.at(-1).vphase, seen.at(-1).text], ['unnamed', 1, 'unnamed', DETAIL])
})

test('#8955 進度框開著：框裡留原因，「正在開」那一列收掉', async () => {
  const track = { id: ID, node: 'Q', name: '小格', model: '', pendingId: 'pending:Q:1' }
  const partnerDlg = { open: true, progress: { id: ID, vphase: 'opening', text: '', stopped: false, reached: 4 } }
  const launchTrack = { value: [track] }
  const launchPending = { value: [{ id: 'pending:Q:1', launchId: ID, node: 'Q', agent: '小格' }] }
  let done, polls = 0
  const finished = new Promise(r => { done = r })
  const deps = {
    partnerDlg, launchTrack, launchPending, withReached, isFinalLaunch, resolveTyped,
    trackLaunch: (t, o) => { const p = trackLaunch(t, { ...o, alive: () => o.alive() && polls < 3, sleep: async () => {} }); void p.then(done); return p },
    friends: { value: [] }, remoteLaunchers: { value: {} }, launchUnseen: { started() {}, gaveUp() { assert.fail('不算等不到') } },
    core: { refreshRoster: async () => {}, friends: new Map() },
  }
  const file = '../../ui/pages/list/ads-terms.mjs'
  const run = new Function(...Object.keys(deps), `let followSeq = 0\nlet paintSeq = 0\n${pageFunction(file, 'function dropCancelledLaunch(')}\n${pageFunction(file, 'function followPartnerLaunch(')}\nreturn followPartnerLaunch`)(...Object.values(deps))
  run(track, { launchers: async () => { polls++; return { launches: [ROW] } } })
  await finished
  await new Promise(r => setImmediate(r))
  assert.deepEqual([partnerDlg.progress.vphase, partnerDlg.progress.text], ['unnamed', DETAIL])
  assert.deepEqual([launchTrack.value, launchPending.value], [[], []])
})

test('#8955 進度框已經關掉：背景輪詢跳一次提示，並收掉「正在開」那一列', async () => {
  const notices = []
  const launchTrack = { value: [{ id: ID, node: 'Q', name: '小格', pendingId: 'pending:Q:1' }] }
  const launchPending = { value: [{ id: 'pending:Q:1', launchId: ID, node: 'Q', agent: '小格' }] }
  const deps = {
    launchTrack, launchPending, partnerDlg: { open: false }, dialogWatching, applyLaunchStuck, collectLaunchFailures, collectLaunchModelUsed,
    launchApi: { launchers: async () => ({ launches: [ROW] }) }, showLaunchNotice: n => notices.push(n), showLaunchOkToast() {},
    launchFailedNoticeText: () => assert.fail('不是失敗'), termUnnamed, t, resolvePending: p => p, friends: { value: [] }, info: { node: 'P' },
    findInvisibleLaunchTimeouts: () => [], partnerNoticeApi: null, shouldActOnLaunchTimeout: () => false, termServiceTrustNoticeText: () => null,
  }
  const poll = new Function(...Object.keys(deps), `async ${pageFunction('../../ui/pages/list/buddy-menu.mjs', 'function pollLaunchResults(')}\nreturn pollLaunchResults`)(...Object.values(deps))
  await poll()
  await poll()
  assert.deepEqual(notices, [{ title: TITLE, body: DETAIL }])
  assert.deepEqual([launchTrack.value, launchPending.value], [[], []])
})
