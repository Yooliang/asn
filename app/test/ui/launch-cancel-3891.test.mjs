import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LAUNCH_CANCELLED_TEXT, CANCEL_GONE_TEXT, CANCEL_SENDING_TEXT, launchCancelErrorText, launchInProgress, launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { resolveTyped } from '../../ui/lib/partner-id.mjs'
import { cancelLaunch, trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { LAUNCH_ACTION_TEXT, isFinalLaunch, launchStage, withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { applyLaunchStuck } from '../../ui/lib/partner/partner.mjs'
import { collectLaunchFailures } from '../../ui/lib/partner/partner-launch-notify.mjs'
import { makeMobileLaunchApi, transport } from '../../ui/lib/core/tauri.mjs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { TRANSPORT_METHODS } from '../../ui/shells/transports.mjs'

const ID = '11111111-1111-1111-1111-111111111111'
const stuckRow = { id: ID, status: 'unconfirmed', stuck_code: 'trust', detail: '已停止等待，視窗仍開著' }

test('#3891 發起端取消：後台取消狀態換成進度字，已取消與被拒都照實講', () => {
  assert.deepEqual(launchProgressView({ ...stuckRow, cancel_status: 'pending' }, false, '小書'), { phase: 'cancelling', text: CANCEL_SENDING_TEXT, cancelState: 'pending' })
  assert.deepEqual(launchProgressView({ ...stuckRow, cancel_status: 'taken' }, false, '小書').phase, 'cancelling')
  assert.deepEqual(launchProgressView({ id: ID, status: 'failed', cancel_status: 'done', cancel_outcome: 'closed', cancel_detail: '已關掉' }, false, '小書'), { phase: 'cancelled', text: LAUNCH_CANCELLED_TEXT, cancelState: 'done' })
  assert.equal(launchProgressView({ id: ID, status: 'failed', cancel_status: 'done', cancel_outcome: 'gone' }, false, '小書').text, CANCEL_GONE_TEXT)
  const refused = launchProgressView({ ...stuckRow, cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: '這位夥伴已經對上號，不能用取消關掉' }, false, '小書')
  assert.equal(refused.text, '這位夥伴已經對上號，不能用取消關掉')
  assert.equal(refused.cancelState, 'done')
  assert.ok(refused.stuck)
})

test('#3891 發起端取消：電腦與手機共用的進度畫面，卡住時給取消、取消中不重複給、已取消給再試一次', () => {
  const stuck = { vphase: 'waiting', text: '停在確認畫面', stuck: 'trust', stopped: true, reached: 5, canCancel: true }
  for (const canView of [true, false]) {
    const s = launchStage({ progress: stuck, canView })
    assert.ok(s.actions.includes('cancel'), `canView=${canView}`)
    assert.equal(LAUNCH_ACTION_TEXT.cancel, '取消這次開窗')
  }
  assert.ok(!launchStage({ progress: { ...stuck, canCancel: false }, canView: true }).actions.includes('cancel'), '本機開窗沒有開窗編號，不給取消')
  assert.ok(!launchStage({ progress: { ...stuck, cancelling: true }, canView: true }).actions.includes('cancel'))
  assert.deepEqual(launchStage({ progress: { vphase: 'cancelling', text: CANCEL_SENDING_TEXT, reached: 5, canCancel: false, cancelling: true } }).actions, ['close'])
  assert.deepEqual(launchStage({ progress: { vphase: 'cancelled', text: LAUNCH_CANCELLED_TEXT, reached: 5 } }).actions, ['retry', 'close'])
  assert.equal(isFinalLaunch('cancelled'), true)
  assert.ok(launchStage({ progress: { vphase: 'opening', text: '正在啟動', reached: 4, canCancel: true } }).actions.includes('cancel'))
})

test('#3891 發起端取消：送出開窗編號、等那台回報關掉，畫面變已取消', async () => {
  const sent = []
  const updates = []
  let polls = 0
  const api = {
    launchCancel: async id => { sent.push(id); return { ok: true, cancel_status: 'pending' } },
    launchers: async ids => {
      assert.deepEqual(ids, [ID])
      polls++
      return { launches: [{ ...stuckRow, ...(polls < 2 ? { cancel_status: 'taken' } : { status: 'failed', cancel_status: 'done', cancel_outcome: 'closed', cancel_detail: '已關掉' }) }] }
    },
  }
  const r = await cancelLaunch({ id: ID, node: 'Q', name: '小書', stuck: 'trust', stopped: true, vphase: 'waiting' }, {
    api, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {},
  })
  assert.equal(r, 'cancelled')
  assert.deepEqual(sent, [ID])
  assert.equal(updates[0].vphase, 'cancelling')
  assert.deepEqual([updates.at(-1).vphase, updates.at(-1).text, updates.at(-1).canCancel, updates.at(-1).cancelling], ['cancelled', LAUNCH_CANCELLED_TEXT, false, false])
})

test('#3891 發起端取消：還沒被取走就取消、後台直接回已不在，不用再等', async () => {
  const updates = []
  const api = {
    launchCancel: async () => ({ ok: true, cancel_status: 'done', cancel_outcome: 'gone', cancel_detail: '已經不在了' }),
    launchers: async () => { throw new Error('不該再查') },
  }
  const r = await cancelLaunch({ id: ID, node: 'Q', name: '小書', stopped: false, vphase: 'sending' }, { api, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {} })
  assert.equal(r, 'cancelled')
  assert.equal(updates.at(-1).text, CANCEL_GONE_TEXT)
})

test('#3891 發起端取消：那台拒絕時照實顯示原因，不再給取消鈕', async () => {
  const updates = []
  const api = {
    launchCancel: async () => ({ ok: true, cancel_status: 'pending' }),
    launchers: async () => ({ launches: [{ ...stuckRow, cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: '找不到這次開窗的紀錄，請到那台電腦確認' }] }),
  }
  const r = await cancelLaunch({ id: ID, node: 'Q', name: '小書', stuck: 'trust', stopped: true, vphase: 'waiting' }, { api, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {} })
  assert.equal(r, 'refused')
  assert.deepEqual([updates.at(-1).text, updates.at(-1).canCancel, updates.at(-1).stopped], ['找不到這次開窗的紀錄，請到那台電腦確認', false, true])
})

test('#3891 發起端取消：送出失敗講白話，取消鈕回來可以再按', async () => {
  const updates = []
  const api = { launchCancel: async () => { throw new Error('launch_cancel HTTP 429 rate_limited') }, launchers: async () => ({ launches: [] }) }
  const r = await cancelLaunch({ id: ID, node: 'Q', name: '小書', stuck: 'trust', stopped: true, vphase: 'waiting' }, { api, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {} })
  assert.equal(r, 'error')
  assert.deepEqual([updates.at(-1).text, updates.at(-1).canCancel, updates.at(-1).cancelling], ['這台設備這個小時取消太多次了，請稍後再試', true, false])
  assert.equal(launchCancelErrorText('launch_cancel HTTP 404 not_found'), '找不到這次開窗的紀錄，可能已經處理完了，請看名單確認')
  assert.ok(!launchCancelErrorText('launch_cancel HTTP 500 internal').includes('HTTP'))
})

test('#3891 發起端取消：追蹤中看到已取消就停，逾時停下仍留著取消鈕', async () => {
  const updates = []
  const r = await trackLaunch({ id: ID, node: 'Q', name: '小書', canCancel: true }, {
    api: { launchers: async () => ({ launches: [{ id: ID, status: 'failed', cancel_status: 'done', cancel_outcome: 'closed' }] }) },
    friends: () => [], launcherOf: () => null, refreshRoster: async () => {}, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {},
  })
  assert.equal(r, 'cancelled')
  assert.deepEqual([updates.at(-1).vphase, updates.at(-1).canCancel], ['cancelled', false])

  let clock = 0
  const late = []
  await trackLaunch({ id: ID, node: 'Q', name: '小書', canCancel: true }, {
    api: { launchers: async () => ({ launches: [stuckRow] }) },
    friends: () => [], launcherOf: () => null, refreshRoster: async () => {}, onUpdate: v => late.push(v), alive: () => true,
    now: () => clock, sleep: async ms => { clock += ms + 200_000 },
  })
  assert.deepEqual([late.at(-1).stopped, late.at(-1).canCancel], [true, true])
})

test('#3891 發起端取消：已取消的暫時列拿掉，背景不跳失敗提示', () => {
  const pending = [{ id: 'pending:Q:1', node: 'Q', agent: '小書', stuck: 'trust' }, { id: 'pending:Q:2', node: 'Q', agent: '小明' }]
  const tracks = [{ id: ID, pendingId: 'pending:Q:1', name: '小書' }]
  const row = { id: ID, status: 'failed', detail: '已關掉', cancel_status: 'done', cancel_outcome: 'closed' }
  assert.deepEqual(applyLaunchStuck(pending, tracks, [row]).map(p => p.id), ['pending:Q:2'])
  assert.deepEqual(collectLaunchFailures([row], tracks), [])
  assert.equal(collectLaunchFailures([{ ...row, cancel_outcome: 'refused' }], tracks).length, 1)
})

test('#3891 發起端取消：手機走要本人簽章的指令，傳輸清單兩邊都要有這個方法', async () => {
  const calls = []
  const api = makeMobileLaunchApi(async (cmd, args) => { calls.push([cmd, args]); return { ok: true } })
  await api.launchCancel(ID)
  assert.deepEqual(calls, [['android_launch_cancel', { id: ID }]])
  assert.ok(TRANSPORT_METHODS.launch.includes('launchCancel'))
  const deskCalls = []
  const origHost = host
  setHost({ ...origHost, invoke: async (cmd, args) => { deskCalls.push([cmd, args]); return { ok: true } } })
  try {
    await transport.launchCancel(ID)
  } finally { setHost(origHost) }
  assert.deepEqual(deskCalls, [['relay_launch_cancel', { id: ID }]])
})

test('#3891 發起端取消：追蹤逾時沿用最後取消狀態，進行中與被拒都不復活取消鈕', async () => {
  const refusedText = '這位夥伴已經對上號，不能用取消關掉'
  for (const [row, want] of [
    [{ ...stuckRow, cancel_status: 'taken' }, { vphase: 'cancelling', text: CANCEL_SENDING_TEXT, canCancel: false, cancelling: true, cancelState: 'pending' }],
    [{ ...stuckRow, cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: refusedText }, { vphase: 'waiting', text: refusedText, canCancel: false, cancelling: false, cancelState: 'done' }],
  ]) {
    let clock = 0
    const updates = []
    await trackLaunch({ id: ID, node: 'Q', name: '小書', canCancel: true }, {
      api: { launchers: async () => ({ launches: [row] }) },
      friends: () => [], launcherOf: () => null, refreshRoster: async () => {}, onUpdate: v => updates.push(v), alive: () => true,
      now: () => clock, sleep: async ms => { clock += ms + 200_000 },
    })
    const last = updates.at(-1)
    assert.deepEqual({ vphase: last.vphase, text: last.text, canCancel: last.canCancel, cancelling: last.cancelling, cancelState: last.cancelState }, want)
    assert.equal(last.stopped, true)
    assert.ok(!launchStage({ progress: { ...last, reached: 5 }, canView: true }).actions.includes('cancel'))
  }
})

test('#3891 發起端取消：追蹤中斷沿用最後取消狀態，進行中與被拒都不復活取消鈕', async () => {
  const refusedText = '這位夥伴已經對上號，不能用取消關掉'
  for (const [row, want] of [
    [{ ...stuckRow, cancel_status: 'pending' }, { vphase: 'cancelling', text: CANCEL_SENDING_TEXT, canCancel: false, cancelling: true, cancelState: 'pending' }],
    [{ ...stuckRow, cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: refusedText }, { vphase: 'waiting', text: refusedText, canCancel: false, cancelling: false, cancelState: 'done' }],
  ]) {
    let calls = 0
    const updates = []
    await trackLaunch({ id: ID, node: 'Q', name: '小書', canCancel: true }, {
      api: { launchers: async () => ({ launches: [row] }) },
      friends: () => { calls++; if (calls > 1) throw new Error('名單讀不到'); return [] },
      launcherOf: () => null, refreshRoster: async () => {}, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {},
    })
    const last = updates.at(-1)
    assert.deepEqual({ vphase: last.vphase, text: last.text, canCancel: last.canCancel, cancelling: last.cancelling, cancelState: last.cancelState }, want)
    assert.equal(last.stopped, true)
    assert.ok(!launchStage({ progress: { ...last, reached: 5 }, canView: true }).actions.includes('cancel'))
  }
})

test('#3891 發起端取消：送出出錯先查後台，已收到就接續等結果、不當沒送出', async () => {
  const updates = []
  let polls = 0
  const api = {
    launchCancel: async () => { throw new Error('launch_cancel HTTP 502') },
    launchers: async ids => {
      assert.deepEqual(ids, [ID])
      polls++
      return { launches: [{ ...stuckRow, ...(polls < 3 ? { cancel_status: 'taken' } : { status: 'failed', cancel_status: 'done', cancel_outcome: 'closed', cancel_detail: '已關掉' }) }] }
    },
  }
  const r = await cancelLaunch({ id: ID, node: 'Q', name: '小書', stuck: 'trust', stopped: true, vphase: 'waiting' }, {
    api, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {},
  })
  assert.equal(r, 'cancelled')
  assert.ok(polls >= 3)
  assert.ok(!updates.some(v => v.canCancel), '後台已收到取消，途中不把取消鈕還回來')
  assert.deepEqual([updates.at(-1).vphase, updates.at(-1).text, updates.at(-1).cancelState], ['cancelled', LAUNCH_CANCELLED_TEXT, 'done'])
})

test('#3891 發起端取消：送出出錯且查到已完成或被拒，照後台結果收尾', async () => {
  for (const [row, want, text] of [
    [{ id: ID, status: 'failed', cancel_status: 'done', cancel_outcome: 'gone', cancel_detail: '已經不在了' }, 'cancelled', CANCEL_GONE_TEXT],
    [{ ...stuckRow, cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: '找不到這次開窗的紀錄，請到那台電腦確認' }, 'refused', '找不到這次開窗的紀錄，請到那台電腦確認'],
  ]) {
    const updates = []
    const api = {
      launchCancel: async () => { throw new Error('連線中斷') },
      launchers: async () => ({ launches: [row] }),
    }
    const r = await cancelLaunch({ id: ID, node: 'Q', name: '小書', stuck: 'trust', stopped: true, vphase: 'waiting' }, {
      api, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {},
    })
    assert.equal(r, want)
    assert.deepEqual([updates.at(-1).text, updates.at(-1).canCancel, updates.at(-1).cancelState], [text, false, 'done'])
  }
})

test('#3891 發起端取消：送出出錯且後台查不到取消狀態，才當沒送出給再按', async () => {
  for (const launchers of [
    async () => ({ launches: [{ ...stuckRow, cancel_status: null }] }),
    async () => ({ launches: [] }),
    async () => { throw new Error('launchers HTTP 502') },
  ]) {
    const updates = []
    const api = { launchCancel: async () => { throw new Error('launch_cancel HTTP 429 rate_limited') }, launchers }
    const r = await cancelLaunch({ id: ID, node: 'Q', name: '小書', stuck: 'trust', stopped: true, vphase: 'waiting' }, {
      api, onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {},
    })
    assert.equal(r, 'error')
    assert.deepEqual([updates.at(-1).text, updates.at(-1).canCancel, updates.at(-1).cancelling, updates.at(-1).cancelState], ['這台設備這個小時取消太多次了，請稍後再試', true, false, ''])
  }
})

function pageFunction(head) {
  const src = fs.readFileSync(new URL('../../ui/pages/list/ads-terms.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const from = src.indexOf(head), to = src.indexOf('\n}\n', from)
  assert.ok(from >= 0 && to > from, `找不到 ${head}`)
  return src.slice(from, to + 2)
}

test('#3891 發起端取消：電腦取消中關閉對話框，背景輪詢跑完更新追蹤與暫時列', async () => {
  const partnerDlg = { open: true, node: 'Q', name: '小書', progress: { id: ID, vphase: 'waiting', text: '停在確認畫面', stuck: 'trust', stopped: true, reached: 5, canCancel: true, cancelling: false } }
  const launchTrack = { value: [{ id: ID, node: 'Q', name: '小書', pendingId: 'pending:Q:1' }] }
  const launchPending = { value: [{ id: 'pending:Q:1', launchId: ID, node: 'Q', agent: '小書', stuck: 'trust' }] }
  const launchApi = {
    launchCancel: async () => { partnerDlg.open = false; return { ok: true, cancel_status: 'pending' } },
    launchers: async () => ({ launches: [{ id: ID, status: 'failed', cancel_status: 'done', cancel_outcome: 'closed', cancel_detail: '已關掉' }] }),
  }
  const deps = { partnerDlg, launchTrack, launchPending, launchApi, cancelLaunch, withReached, friends: { value: [] }, core: { refreshRoster: async () => {} } }
  const cancelPartnerLaunch = new Function(...Object.keys(deps), `let followSeq = 0\n${pageFunction('function dropCancelledLaunch(')}\n${pageFunction('async function cancelPartnerLaunch()')}\nreturn cancelPartnerLaunch`)(...Object.values(deps))
  await cancelPartnerLaunch()
  assert.equal(partnerDlg.open, false)
  assert.deepEqual([partnerDlg.progress.vphase, partnerDlg.progress.text, partnerDlg.progress.canCancel], ['cancelled', LAUNCH_CANCELLED_TEXT, false])
  assert.deepEqual(launchTrack.value, [])
  assert.deepEqual(launchPending.value, [])
})

test('#3891 發起端取消：電腦取消中關閉又開新對話框，舊結果不蓋掉新進度但照樣清追蹤', async () => {
  const partnerDlg = { open: true, node: 'Q', name: '小書', progress: { id: ID, vphase: 'waiting', text: '停在確認畫面', stuck: 'trust', stopped: true, reached: 5, canCancel: true, cancelling: false } }
  const launchTrack = { value: [{ id: ID, node: 'Q', name: '小書', pendingId: 'pending:Q:1' }] }
  const launchPending = { value: [{ id: 'pending:Q:1', launchId: ID, node: 'Q', agent: '小書', stuck: 'trust' }] }
  const other = { id: '22222222-2222-2222-2222-222222222222', vphase: 'sending', text: '正在發送指令…', reached: 4, canCancel: true, cancelling: false }
  const launchApi = {
    launchCancel: async () => { partnerDlg.open = true; partnerDlg.progress = other; return { ok: true, cancel_status: 'pending' } },
    launchers: async () => ({ launches: [{ id: ID, status: 'failed', cancel_status: 'done', cancel_outcome: 'gone', cancel_detail: '已經不在了' }] }),
  }
  const deps = { partnerDlg, launchTrack, launchPending, launchApi, cancelLaunch, withReached, friends: { value: [] }, core: { refreshRoster: async () => {} } }
  const cancelPartnerLaunch = new Function(...Object.keys(deps), `let followSeq = 0\n${pageFunction('function dropCancelledLaunch(')}\n${pageFunction('async function cancelPartnerLaunch()')}\nreturn cancelPartnerLaunch`)(...Object.values(deps))
  await cancelPartnerLaunch()
  assert.equal(partnerDlg.progress, other)
  assert.deepEqual(launchTrack.value, [])
  assert.deepEqual(launchPending.value, [])
})

const fastCancel = (t, o) => cancelLaunch(t, { ...o, sleep: async () => {} })
const fastTrack = (t, o) => trackLaunch(t, { ...o, sleep: async () => {} })
const newWindow = { id: 'Q/p_aaaaaaaaaaaaaaaaaaaa', node: 'Q', partnerId: 'p_aaaaaaaaaaaaaaaaaaaa', agent: '小書', status: 'online' }
async function untilDone(get) {
  for (let i = 0; i < 100 && get() !== 'done'; i++) await new Promise(r => setImmediate(r))
}

test('#3891 發起端取消：電腦開窗中取消被拒或送出失敗，追蹤接回來等到開好', async () => {
  for (const mode of ['refused', 'error']) {
    const partnerDlg = { open: true, node: 'Q', name: '小書', progress: { id: ID, vphase: 'opening', text: '那台設備正在啟動…', stuck: '', stopped: false, reached: 4, canCancel: true, cancelling: false } }
    const launchTrack = { value: [{ id: ID, node: 'Q', name: '小書', model: '', pendingId: 'pending:Q:1' }] }
    const launchPending = { value: [{ id: 'pending:Q:1', launchId: ID, node: 'Q', agent: '小書' }] }
    const friends = { value: [] }
    let polls = 0
    const launchApi = {
      launchCancel: async () => { if (mode === 'error') throw new Error('launch_cancel HTTP 502'); return { ok: true, cancel_status: 'pending' } },
      launchers: async () => {
        polls++
        if (polls === 1) return { launches: mode === 'error' ? [] : [{ id: ID, status: 'taken', cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: '找不到這次開窗的紀錄' }] }
        friends.value = [newWindow]
        return { launches: [{ id: ID, status: 'taken', ...(mode === 'refused' ? { cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: '找不到這次開窗的紀錄' } : {}) }] }
      },
    }
    const deps = { partnerDlg, launchTrack, launchPending, launchApi, cancelLaunch: fastCancel, trackLaunch: fastTrack, withReached, friends, remoteLaunchers: { value: {} }, isFinalLaunch, resolveTyped, launchUnseen: { started() {}, gaveUp() {} }, core: { refreshRoster: async () => {}, friends: new Map([[newWindow.id, newWindow]]) } }
    const cancelPartnerLaunch = new Function(...Object.keys(deps), `let followSeq = 0\nlet paintSeq = 0\n${pageFunction('function dropCancelledLaunch(')}\n${pageFunction('function followPartnerLaunch(')}\n${pageFunction('async function cancelPartnerLaunch()')}\nreturn cancelPartnerLaunch`)(...Object.values(deps))
    await cancelPartnerLaunch()
    await untilDone(() => partnerDlg.progress.vphase)
    assert.equal(partnerDlg.progress.vphase, 'done', mode)
    assert.ok(!partnerDlg.progress.stopped, mode)
    assert.deepEqual(launchTrack.value, [], mode)
  }
})

test('#3891 發起端取消：追蹤中被別台取消，清追蹤與暫時列，不放還沒看到結果的通知也不認成開好', async () => {
  const partnerDlg = { open: true, node: 'Q', name: '小書', friendId: '', progress: { id: ID, vphase: 'opening', text: '那台設備正在啟動…', stuck: '', stopped: false, reached: 4, canCancel: true, cancelling: false } }
  const launchTrack = { value: [{ id: ID, node: 'Q', name: '小書', model: '', pendingId: 'pending:Q:1' }] }
  const launchPending = { value: [{ id: 'pending:Q:1', launchId: ID, node: 'Q', agent: '小書' }] }
  const gaveUp = []
  const deps = { partnerDlg, launchTrack, launchPending, trackLaunch: fastTrack, withReached, friends: { value: [newWindow] }, remoteLaunchers: { value: {} }, isFinalLaunch, resolveTyped, launchUnseen: { started() {}, gaveUp: t => gaveUp.push(t.id) }, core: { refreshRoster: async () => {}, friends: new Map([[newWindow.id, newWindow]]) } }
  const followPartnerLaunch = new Function(...Object.keys(deps), `let followSeq = 0\nlet paintSeq = 0\n${pageFunction('function dropCancelledLaunch(')}\n${pageFunction('function followPartnerLaunch(')}\nreturn followPartnerLaunch`)(...Object.values(deps))
  followPartnerLaunch({ id: ID, node: 'Q', name: '小書', model: '', canCancel: true, pendingId: 'pending:Q:1' }, { launchers: async () => ({ launches: [{ id: ID, status: 'failed', cancel_status: 'done', cancel_outcome: 'closed', cancel_detail: '已關掉' }] }) })
  for (let i = 0; i < 100 && partnerDlg.progress.vphase !== 'cancelled'; i++) await new Promise(r => setImmediate(r))
  for (let i = 0; i < 3; i++) await Promise.resolve()
  assert.deepEqual([partnerDlg.progress.vphase, partnerDlg.progress.canCancel, partnerDlg.friendId], ['cancelled', false, ''])
  assert.deepEqual(launchTrack.value, [])
  assert.deepEqual(launchPending.value, [])
  assert.deepEqual(gaveUp, [])
})

test('#3891 發起端取消：手機開窗中取消被拒或送出失敗，追蹤接回來等到開好', async () => {
  const src = fs.readFileSync(new URL('../../ui/pages/m/use-ops-requests.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const slice = head => {
    const from = src.indexOf(head), to = src.indexOf('\n    }\n', from)
    assert.ok(from >= 0 && to > from, `找不到 ${head}`)
    return src.slice(from, to + 6)
  }
  for (const mode of ['refused', 'error']) {
    const lch = { phase: 'progress', id: ID, node: 'Q', name: '小書', vphase: 'opening', text: '那台設備正在啟動…', stuck: '', stopped: false, reached: 4, canCancel: true, cancelling: false, friendId: '' }
    const friends = { value: [] }
    let polls = 0
    const mobileLaunchApi = {
      launchCancel: async () => { if (mode === 'error') throw new Error('launch_cancel HTTP 502'); return { ok: true, cancel_status: 'pending' } },
      launchers: async () => {
        polls++
        if (polls === 1) return { launches: mode === 'error' ? [] : [{ id: ID, status: 'taken', cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: '找不到這次開窗的紀錄' }] }
        friends.value = [newWindow]
        return { launches: [{ id: ID, status: 'taken', ...(mode === 'refused' ? { cancel_status: 'done', cancel_outcome: 'refused', cancel_detail: '找不到這次開窗的紀錄' } : {}) }] }
      },
    }
    const deps = { lch, mobileLaunchApi, cancelLaunch: fastCancel, trackLaunch: fastTrack, withReached, friends, lchData: { machines: {} }, isFinalLaunch, resolveTyped, banner: { value: null }, onLaunchPage: () => true, launchResultNotice: { gaveUp: () => {} }, core: { refreshRoster: async () => {} } }
    const cancelLaunchAct = new Function(...Object.keys(deps), `let launchFollowSeq = 0\n${slice('async function followLaunch(t)')}\n${slice('async function cancelLaunchAct()')}\nreturn cancelLaunchAct`)(...Object.values(deps))
    await cancelLaunchAct()
    await untilDone(() => lch.vphase)
    assert.equal(lch.vphase, 'done', mode)
    assert.equal(launchInProgress(lch), false, mode)
  }
})
