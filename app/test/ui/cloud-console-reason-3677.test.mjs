import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLOUD_TERM_WHY, barSlots, canOfferConsole, consoleBlock } from '../../ui/lib/chat/actionbar.mjs'
import { WHY_MAX } from '../../ui/lib/partner/partner-menu.mjs'
import { partnerEngine } from '../../ui/lib/partner/partner-ops.mjs'
import { CLOUD_AGENT_MACHINE, buildFriends } from '../../ui/lib/roster/roster.mjs'
import { PID } from '../fake-relay.mjs'

const SELF = 'P'
const ELSEWHERE = '視窗在另一台電腦上'
const agent = (node, name, engine, online) => ({ name, partner_id: PID(node, name), status: 'idle', cwd_label: '', engine, kind: 'window', ...(online ? {} : { online: false }) })
const friendOf = (id, machine, kind, engine, online = true) => {
  const a = agent(id, '夥伴甲', engine, online)
  return buildFriends([{ id, name: '某節點', kind, machine, agents: online ? [a] : [], offline_agents: online ? [] : [a] }], { selfNode: SELF, selfName: '' })[0]
}
const cloudFriend = (engine, online) => friendOf('C', CLOUD_AGENT_MACHINE, 'other', engine, online)
const pcFriend = (id, engine) => friendOf(id, 'Windows 11', 'claude', engine)
const termSlot = f => barSlots(f, { selfNode: SELF, api: true }).find(s => s.key === 'window')
const SHAPES = ['claude', 'agent', 'muse'].flatMap(engine => [[engine, true], [engine, false]])

test('#3677 雲端夥伴的終端那一格：原因是雲端夥伴自己的，不說視窗在另一台電腦上', () => {
  for (const [engine, online] of SHAPES) {
    const label = `引擎 ${engine}、${online ? '在線' : '離線'}`
    const f = cloudFriend(engine, online)
    assert.equal(f.cloudNode, true, `前提：名單成員轉成 cloudNode（${label}）`)
    assert.equal(partnerEngine(f), 'cloud', `前提：認成雲端（${label}）`)
    assert.equal(consoleBlock(f, SELF), CLOUD_TERM_WHY, label)
    assert.equal(canOfferConsole(f, SELF), false, label)
    const s = termSlot(f)
    assert.deepEqual([s.ok, s.reason], [false, CLOUD_TERM_WHY], `大按鈕列那一格（${label}）`)
  }
  assert.notEqual(CLOUD_TERM_WHY, ELSEWHERE)
  assert.ok(CLOUD_TERM_WHY.length > 0 && CLOUD_TERM_WHY.length <= WHY_MAX, '放得進按鈕下面那一行')
})

test('#3677 對照：本機 Claude 視窗沒有原因、背景夥伴與別台電腦的視窗照原本那句', () => {
  const own = pcFriend(SELF, 'claude')
  assert.equal(consoleBlock(own, SELF), '')
  assert.equal(canOfferConsole(own, SELF), true)
  assert.equal(consoleBlock(pcFriend(SELF, 'gemini'), SELF), '內建通道執行，沒有視窗')
  assert.equal(consoleBlock(pcFriend('W', 'claude'), SELF), ELSEWHERE)
  assert.equal(termSlot(pcFriend('W', 'claude')).reason, ELSEWHERE)
})
