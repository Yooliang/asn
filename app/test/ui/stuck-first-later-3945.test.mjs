import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stuckFromRow, stuckTextOf } from '../../ui/lib/launch/stuck-where.mjs'
import { launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { applyLaunchStuck, pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { remotePendingView } from '../../ui/lib/launch/open-wait.mjs'

const LATER_DETAIL = '已停止等待，視窗仍開著；第一句話還沒送出，按確認、視窗開好後會自動補送'
const SELF_DETAIL = '已停止等待，視窗仍開著；第一句話還沒送出，開好後請自己送'
const row = (detail, stuck_code = 'trust') => ({ id: 'L1', status: 'unconfirmed', detail, stuck_code })

test('#3945 橋實際回的兩句說明：會自動補送的畫面講按確認後會自動補送，不叫人自己送', () => {
  const stuckRs = fs.readFileSync(new URL('../../src-tauri/src/bridge/launcher/stuck.rs', import.meta.url), 'utf8')
  assert.ok(stuckRs.includes('"第一句話還沒送出，按確認、視窗開好後會自動補送"'), '橋端自動補送那句改了，這裡要跟著改')
  assert.ok(stuckRs.includes('"第一句話還沒送出，開好後請自己送"'), '橋端請自己送那句改了，這裡要跟著改')
  const later = launchProgressView(row(LATER_DETAIL), false, '小乙').text
  assert.ok(later.endsWith('已停止等待，那扇視窗還開著。第一句話還沒送出，按確認後會自動補送。'), later)
  assert.ok(!later.includes('請自己'), later)
  const laterWithScreen = launchProgressView(row(`${LATER_DETAIL}。是否信任這個資料夾`), false, '小乙').text
  assert.ok(laterWithScreen.includes('按確認後會自動補送') && !laterWithScreen.includes('請自己'), laterWithScreen)
})

test('#3945 不會補送的照舊請使用者自己送', () => {
  const self = launchProgressView(row(SELF_DETAIL), false, '小乙').text
  assert.ok(self.endsWith('已停止等待，那扇視窗還開著。第一句話沒有送出，看完畫面後請自己再送。'), self)
  assert.ok(!self.includes('自動補送'), self)
  assert.deepEqual(
    [stuckFromRow(row(LATER_DETAIL)).firstLater, stuckFromRow(row(SELF_DETAIL)).firstLater],
    [true, false],
  )
})

test('#3945 名單暫時列點進去：自動補送與請自己送分得出來，換句時畫面跟著換', () => {
  const pend = pendingFriend({ node: 'n9', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', t0: 1 })
  const tracks = [{ id: 'L1', pendingId: pend.id }]
  const [later] = applyLaunchStuck([pend], tracks, [row(LATER_DETAIL)])
  const laterNote = remotePendingView(later, { hasView: true, hasInput: true, avail: true }).note
  assert.ok(laterNote.includes('第一句話還沒送出，按確認後會自動補送。') && !laterNote.includes('請自己'), laterNote)
  const [self] = applyLaunchStuck([later], tracks, [row(SELF_DETAIL)])
  assert.notEqual(self, later, '只換了補送與否也要換物件，不然畫面不會重畫')
  const selfNote = remotePendingView(self, { hasView: true, hasInput: true, avail: true }).note
  assert.ok(selfNote.includes('第一句話沒有送出，看完畫面後請自己再送。') && !selfNote.includes('自動補送'), selfNote)
  const [cleared] = applyLaunchStuck([self], tracks, [{ id: 'L1', status: 'ok' }])
  assert.deepEqual([cleared.firstNotSent, cleared.firstLater], [false, false])
})

test('#3945 找不到視窗又會自動補送：不說視窗還開著，也不叫人自己送', () => {
  const text = stuckTextOf(stuckFromRow(row(LATER_DETAIL, 'no_window')), '小乙')
  assert.ok(text.endsWith('已停止等待。第一句話還沒送出，按確認後會自動補送。'), text)
  assert.ok(!text.includes('還開著') && !text.includes('請自己'), text)
})
