import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ADOPT_LABEL, GROK_ADOPT_SINCE, PROCESS_WHY, SELF_PULL_LABEL, dialogEngine, menuItems, opFormError } from '../../ui/lib/partner/partner-ops.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'

const ROWS = JSON.parse(readFileSync(new URL('../../../shared/test-vectors/scanned-rows-6526.json', import.meta.url), 'utf8'))
const MEMBERS = Object.entries(ROWS).map(([node, agents]) => ({ id: node, name: node, agents }))
const FRIENDS = buildFriends(MEMBERS, { selfNode: 'phone', selfName: '手機' })
const row = (node, pid) => FRIENDS.find(f => f.id === `${node}/proc:${pid}`)
const machine = { online: true, launcher: { profiles: [{ id: 'claude' }] } }
const asn = version => [{ status: 'online', version }]
const ctx = (extra = {}) => ({ machines: { windows: machine, linux: machine }, loaded: true, signedIn: true, asn: { windows: asn(GROK_ADOPT_SINCE), linux: asn(GROK_ADOPT_SINCE) }, ...extra })
const adopt = (f, c = ctx()) => menuItems(f, c).find(i => i.key === 'handover')
const LINUX = () => row('linux', 2234)
const WINDOWS = () => row('windows', 1234)

test('#6526 掃描真的產生的條目：Windows 與 Linux 的前景 Grok 都能按「接手」，開的是 Grok 的確認框', () => {
  assert.equal(FRIENDS.length, 10, '兩台各五筆都進名單')
  for (const f of [WINDOWS(), LINUX()]) {
    assert.deepEqual([adopt(f).label, adopt(f).ok, adopt(f).reason], [ADOPT_LABEL, true, ''], f.agent)
    assert.equal(dialogEngine(f), 'adopt', f.agent)
    assert.match(opFormError(f, 'handover', {}, adopt(f)), /先勾選確認：會先關掉原本的 grok/, f.agent)
  }
})

test('#6526 同一批條目裡，能按接手的只有這四個；背景的 Grok 兩邊都不行', () => {
  const ok = FRIENDS.filter(f => adopt(f).ok && adopt(f).label === ADOPT_LABEL).map(f => f.agent).sort()
  assert.deepEqual(ok, ['grok #2234', 'grok · grok 4.6 #1234（前景）', 'pi #2236', 'pi · MiniMax #1236（前景）'].sort())
  for (const f of [row('windows', 1235), row('linux', 2235)]) {
    assert.deepEqual([adopt(f).ok, adopt(f).reason], [false, PROCESS_WHY], f.agent)
  }
})

test('#6526 Gemini 的「接進收發室」條件不變：只有寫著前景的才有', () => {
  assert.deepEqual([adopt(row('windows', 1237)).label, adopt(row('windows', 1237)).ok], [SELF_PULL_LABEL, true])
  assert.equal(adopt(row('linux', 2237)).ok, false)
})

test('#6526 對方電腦的 ASN 太舊：Grok 的「接手」變灰並說要先更新，pi 不受影響', () => {
  const old = ctx({ asn: { windows: asn('0.4.99'), linux: asn('0.4.99') } })
  for (const f of [WINDOWS(), LINUX()]) assert.deepEqual([adopt(f, old).label, adopt(f, old).ok, adopt(f, old).reason], [ADOPT_LABEL, false, t('partner.grok_adopt_old')], f.agent)
  assert.equal(adopt(row('linux', 2236), old).ok, true)
  assert.equal(opFormError(LINUX(), 'handover', { ack: true }, adopt(LINUX(), old)), t('partner.grok_adopt_old'), '變灰的送不出去')
})

test('#6526 版本從哪裡看：同一台有多個 ASN 取最新的；沒有在線的看最後一次回報；都沒有就交給那台電腦自己擋', () => {
  const reason = extra => adopt(LINUX(), ctx(extra)).reason
  assert.equal(reason({ asn: { linux: [...asn('0.4.1'), ...asn('0.5.2')] } }), '')
  assert.equal(reason({ asn: {}, asnLast: { linux: { version: '0.4.1' } } }), t('partner.grok_adopt_old'))
  assert.equal(reason({ asn: {}, asnLast: { linux: { version: '0.5.0' } } }), '')
  assert.equal(reason({ asn: {} }), '')
})

test('#6526 自己這台不看版本；沒登入、電腦不在線的原因排在版本前面', () => {
  const old = { asn: { linux: asn('0.4.1') } }
  assert.equal(adopt(LINUX(), ctx({ ...old, selfNode: 'linux' })).ok, true)
  assert.equal(adopt(LINUX(), ctx({ ...old, selfNode: 'windows' })).ok, false)
  assert.notEqual(adopt(LINUX(), ctx({ ...old, signedIn: false })).reason, t('partner.grok_adopt_old'))
  assert.notEqual(adopt(LINUX(), ctx({ ...old, machines: { linux: { online: false } } })).reason, t('partner.grok_adopt_old'))
})

test('#6526 名單的管理選單把版本與自己這台交給判斷', () => {
  const src = readFileSync(new URL('../../ui/pages/list/buddy-menu.mjs', import.meta.url), 'utf8')
  const line = src.split('\n').find(l => l.startsWith('export const buddyOpsCtx'))
  for (const part of ['asn: asnMap.value', 'asnLast: asnLastMap.value', 'selfNode: info.node']) assert.ok(line.includes(part), part)
})
