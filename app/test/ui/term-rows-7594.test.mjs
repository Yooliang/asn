import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { groupHeading } from '../../ui/lib/roster/tabs.mjs'
import { DEFAULT_DIMS } from '../../ui/lib/roster/dims.mjs'
import { rosterShownGroups } from '../../ui/lib/chat/search.mjs'
import { withArchivedGroup } from '../../ui/lib/partner/archive.mjs'
import { termFriends } from '../../ui/lib/term/term-chat.mjs'
import { holdsTerms, termsOnPage, withTermGroup } from '../../ui/lib/roster/term-group.mjs'
import { PID, fid } from '../fake-relay.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const friend = (node, nick, o = {}) => ({ id: fid(node, nick), node, agent: nick, nick, engine: 'claude', status: 'idle', partnerId: PID(node, nick), ...o })
const FRIENDS = [friend('P', '小牧'), friend('W', '阿松')]
const TERMS = termFriends([{ id: '5', profile: 'codex', folder: '專案', title: 'codex #5', state: 'idle' }, { id: '9', profile: 'grok', folder: '', title: 'grok #9', state: 'waiting_user', adopted: true }], { selfNode: 'P' })
const page = o => ({ tabDim: 'device', tabKey: 'P', groupDim: 'status', selfNode: 'P', query: '', plainText: t => String(t), pins: [], ...o })
const roster = (o, { friends = FRIENDS, archived = [] } = {}) => {
  const p = page(o), terms = termsOnPage(TERMS, p)
  const groups = withTermGroup(withArchivedGroup(rosterShownGroups(friends, p), archived), terms, 'P')
  return groups.map(g => ({ heading: groupHeading(g), rows: [...g.items.map(f => f.nick), ...(holdsTerms(g, 'P') ? terms.map(t => t.nick) : [])] }))
}
const termHeads = r => r.filter(g => g.rows.some(n => /codex|grok/.test(n))).map(g => g.heading)

test('#7594 預設分組：這台開著的終端列在名單，標題寫終端與幾個', () => {
  assert.deepEqual([DEFAULT_DIMS.tabDim, DEFAULT_DIMS.groupDim], ['device', 'status'])
  assert.deepEqual(roster({}).at(-1), { heading: '終端 (2)', rows: ['codex・專案', 'grok #9'] })
})

test('#7594 不管分頁和分組怎麼選，終端都剛好出現一次；依設備分組時照舊在這台那一組', () => {
  for (const tabDim of ['device', 'none']) for (const groupDim of ['status', 'engine', 'device', 'none']) {
    const r = roster({ tabDim, tabKey: tabDim === 'none' ? null : 'P', groupDim })
    assert.equal(r.flatMap(g => g.rows).filter(n => n === 'codex・專案').length, 1, `${tabDim}／${groupDim}`)
    if (groupDim === 'device') assert.ok(!termHeads(r).includes('終端 (2)'), `${tabDim}／${groupDim}`)
  }
})

test('#7594 看別台電腦的分頁：不列這台的終端', () => {
  assert.deepEqual(termHeads(roster({ tabKey: 'W' })), [])
  assert.deepEqual(termHeads(roster({ tabKey: 'W', groupDim: 'device' })), [])
})

test('#7594 分頁依廠商：只列那一家的終端；搜尋時只列名字對得上的', () => {
  assert.deepEqual(roster({ tabDim: 'engine', tabKey: 'codex' }).at(-1), { heading: '終端 (1)', rows: ['codex・專案'] })
  assert.deepEqual(roster({ query: 'grok' }).at(-1), { heading: '終端 (1)', rows: ['grok #9'] })
  assert.deepEqual(termHeads(roster({ query: '沒有這個' })), [])
})

test('#7594 只有終端、沒有夥伴也看得到；已封存照舊在最後面', () => {
  assert.deepEqual(roster({}, { friends: [] }), [{ heading: '終端 (2)', rows: ['codex・專案', 'grok #9'] }])
  const r = roster({}, { archived: [friend('P', '舊的', { archived: true })] })
  assert.deepEqual(r.slice(-2).map(g => g.heading), ['終端 (2)', '已封存（1）'])
})

test('#7594 沒有終端就沒有「終端」那一組；名單頁寬版與窄版都接上，只有終端時不寫沒有視窗', () => {
  const groups = rosterShownGroups(FRIENDS, page({}))
  assert.equal(withTermGroup(groups, [], 'P'), groups)
  const js = jsSource('ui/pages/list/use-tabs-prefs.mjs')
  const at = js.slice(js.indexOf('const partnerGroups ='), js.indexOf('const onlyLabel ='))
  assert.equal(at.split('withTermGroup(placedGroups(), termRows.value, info.node)').length, 3)
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(html, /v-else-if="!shown\.length && !termRows\.length">\{\{ emptyText \}\}/)
  assert.match(html, /<li v-for="r in termsIn\(g\)" :key="r\.id">\s*<asn-roster-row kind="term"/)
})
