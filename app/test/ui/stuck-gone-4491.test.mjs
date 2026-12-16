import test from 'node:test'
import assert from 'node:assert/strict'
import { FIRST_NOT_SENT_MARK, GAVE_UP_MARK, stuckFromRow, stuckTextOf } from '../../ui/lib/launch/stuck-where.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { applyLaunchStuck, pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { remotePendingView } from '../../ui/lib/launch/open-wait.mjs'

const row = (code, detail = `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}`) => ({ id: 'L1', status: 'unconfirmed', stuck_code: code, detail })

test('#4491 找不到視窗又已停止等待：精靈那一行不說視窗還開著，也不叫人看畫面', () => {
  const { text } = launchProgressView(row('no_window'), false, '小乙')
  assert.equal(text, '那台的終端服務裡找不到這個視窗，可能已經結束了。已停止等待。第一句話沒有送出。')
  assert.ok(!text.includes('還開著') && !text.includes('看完畫面'), text)
})

test('#4491 沒有第一句話時只說已停止等待', () => {
  const text = stuckTextOf(stuckFromRow(row('no_window', GAVE_UP_MARK)), '小乙')
  assert.ok(text.endsWith('可能已經結束了。已停止等待。'), text)
})

test('#4491 其他代號照舊說視窗還開著', () => {
  for (const { code } of STUCK_SCREENS) {
    if (code === 'no_window') continue
    const text = stuckTextOf(stuckFromRow(row(code)), '小乙')
    assert.ok(text.endsWith('已停止等待，那扇視窗還開著。第一句話沒有送出，看完畫面後請自己再送。'), `${code}：${text}`)
  }
})

test('#4491 開到別台、還沒進名單的那一列點進去：no_window 不說視窗還開著，其他代號照舊', () => {
  const pend = pendingFriend({ node: 'n9', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', t0: 1 })
  for (const { code } of STUCK_SCREENS) {
    const [friend] = applyLaunchStuck([pend], [{ id: 'L1', pendingId: pend.id }], [row(code)])
    for (const avail of [true, false, null]) {
      const { label, note } = remotePendingView(friend, { hasView: true, hasInput: true, avail })
      const all = label + note
      if (code === 'no_window') assert.ok(all.includes('已停止等待。第一句話沒有送出。') && !all.includes('還開著') && !all.includes('看完畫面'), all)
      else assert.ok(all.includes('已停止等待，那扇視窗還開著。第一句話沒有送出，看完畫面後請自己再送。'), `${code}：${all}`)
    }
  }
})
