import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { partnerLine } from '../../ui/lib/partner/partner-line.mjs'
import { lastWordsAt } from '../../ui/lib/mobile/mobile.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { memberRows } from '../../ui/lib/rooms/groups.mjs'

const NOW = Date.parse('2026-12-26T12:00:00Z')
const ago = min => new Date(NOW - min * 60_000).toISOString()
const PID = 'p_' + '1'.repeat(20)
const roster = extra => [{ id: 'H', name: '家用機', agents: [{ name: '小文', partner_id: PID, online: true, ...extra }] }]
const friendOf = extra => buildFriends(roster(extra), {})[0]
const said = (text, min) => lastWordsAt([{ k: 'them', text, t: NOW - min * 60_000 }, { k: 'me', text: '自己說的', t: NOW }])

test('#8301 名單第二行：狀態和最後回應取比較新的那個，圖示分得出是哪一種', () => {
  const f = friendOf({ status_text: '審 #7788', status_at: ago(5) })
  assert.deepEqual(partnerLine(f, said('做完了', 10), NOW), { icon: 'rename', text: '審 #7788', faded: false })
  assert.deepEqual(partnerLine(f, said('做完了', 2), NOW), { icon: 'msg', text: '做完了', faded: false })
  assert.deepEqual(partnerLine(friendOf({}), said('做完了', 10), NOW), { icon: 'msg', text: '做完了', faded: false })
})

test('#8301 超過 1 小時變淡、超過 24 小時不顯示，狀態和回應同一套', () => {
  const status = min => partnerLine(friendOf({ status_text: '忙', status_at: ago(min) }), said('', 0), NOW)
  const words = min => partnerLine(friendOf({}), said('好', min), NOW)
  for (const line of [status, words]) {
    assert.equal(line(59).faded, false)
    assert.equal(line(61).faded, true)
    assert.equal(line(23 * 60).faded, true)
    assert.equal(line(25 * 60), null)
  }
  assert.equal(partnerLine(friendOf({}), lastWordsAt([]), NOW), null)
})

test('#8301 名單沒給狀態時明寫空的，記住的舊狀態不會留著', () => {
  const f = friendOf({})
  assert.equal(f.statusText, '')
  assert.equal(f.statusAt, 0)
})

test('#8301 群組成員清單：AI 夥伴帶狀態（含別人的），真人與過期的不帶', () => {
  const rows = memberRows([
    { key: 'x:00000000-0000-4000-8000-000000000001', label: '別人的 AI', member_kind: 'ai', mine: false, status_text: '寫測試', status_at: ago(3) },
    { key: 'H~小文', label: '小文', member_kind: 'ai', mine: true, status_text: '昨天的事', status_at: ago(25 * 60) },
    { key: '~u:x', label: '小明', member_kind: 'human', role: 'owner', mine: true, status_text: '不該出現', status_at: ago(1) },
  ], NOW)
  const by = Object.fromEntries(rows.map(r => [r.label, r.line]))
  assert.deepEqual(by['別人的 AI'], { icon: 'rename', text: '寫測試', faded: false })
  assert.equal(by['小文'], null)
  assert.equal(by['小明'], null)
})

test('#8301 三套外觀都看得到鉛筆與對話框：經典外觀預設藏線條圖示，名單第二行要自己打開', () => {
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
  assert.match(read('../../ui/parts/style-settings.css'), /^\.lic\{display:none\}/m)
  assert.match(read('../../ui/themes/base/style.css'), /^\.b-psm\.b-last \.lic\{display:inline-block;/m)
})

test('#8301 關掉或離線的夥伴不顯示狀態：名單只看最後回應，群組成員不帶', () => {
  const fresh = { status_text: '忙', status_at: ago(5) }
  for (const off of [friendOf({ ...fresh, online: false }), buildFriends([{ id: 'H', name: '家用機', offline_agents: [{ name: '小文', partner_id: PID, ...fresh }] }], {})[0]]) {
    assert.equal(off.status, 'offline')
    assert.deepEqual(partnerLine(off, said('做完了', 10), NOW), { icon: 'msg', text: '做完了', faded: false })
    assert.equal(partnerLine(off, lastWordsAt([]), NOW), null)
  }
  const rows = memberRows([{ key: 'H~小文', label: '小文', member_kind: 'ai', mine: true, online: false, ...fresh }], NOW)
  assert.equal(rows[0].line, null)
})
