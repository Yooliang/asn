import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pageItems, pageTabs } from '../../ui/lib/roster/dims.mjs'
import { firstTabKey, normalizeTab } from '../../ui/lib/roster/tabs.mjs'

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
const F = (id, node, extra = {}) => ({ id, nick: id, node, device: node, status: 'online', unread: 0, archived: false, kind: 'pc', engine: 'claude', ...extra })
const asn = node => F(`asn-${node}`, node, { engine: 'asn' })
const ORDER = ['WEB', 'OFFICE', 'LAB']

function visit(steps, { web = true, dim = 'device' } = {}) {
  let tab = 'WEB'
  const seen = []
  for (const friends of steps) {
    const { all } = pageTabs(friends, dim, { selfNode: 'WEB', nodeOrder: ORDER, hideEmptySelf: web })
    if (!normalizeTab(tab, all.map(t => t.key))) tab = firstTabKey(all, web)
    seen.push({ rail: all.map(t => t.key), tab, names: pageItems(friends, dim, tab).map(f => f.id) })
  }
  return seen
}

test('#7125 網頁版：名單讀到之後停在第一台有夥伴的電腦，左欄沒有瀏覽器自己那一格', () => {
  const [before, after] = visit([[], [F('小甲', 'LAB'), F('小丁', 'OFFICE')]])
  assert.deepEqual(before, { rail: ['WEB'], tab: 'WEB', names: [] })
  assert.deepEqual(after, { rail: ['OFFICE', 'LAB'], tab: 'OFFICE', names: ['小丁'] })
})

test('#7125 排在前面的電腦只開著 ASN、沒有夥伴：跳過它，停在有夥伴的那一台', () => {
  const friends = [asn('OFFICE'), F('小甲', 'LAB', { status: 'offline' })]
  const [at] = visit([friends])
  assert.deepEqual([at.rail, at.tab, at.names], [['OFFICE', 'LAB'], 'LAB', ['小甲']])
})

test('#7125 沒有別台電腦、或帳號裡一位夥伴都沒有：照舊看得到自己那一格或第一台', () => {
  assert.deepEqual(visit([[]])[0].tab, 'WEB')
  assert.deepEqual(visit([[asn('OFFICE')]])[0].tab, 'OFFICE')
  assert.equal(firstTabKey([], true), '')
})

test('#7125 桌面版不變：第一格仍是自己，也停在自己', () => {
  const [at] = visit([[F('小甲', 'LAB')]], { web: false })
  assert.deepEqual([at.rail, at.tab], [['WEB', 'LAB'], 'WEB'])
  assert.equal(firstTabKey([{ key: 'WEB', total: 0 }, { key: 'LAB', total: 1 }]), 'WEB')
})

test('#7125 守門：進頁面與點回「夥伴」都用同一個挑法', () => {
  const src = read('../../ui/pages/list/use-tabs-prefs.mjs')
  assert.equal(src.match(/firstTabKey\((d|dev\.value)\.all, hidesOwnTab\(\)\)/g)?.length, 2)
  assert.match(read('../../ui/pages/list/core-roster.mjs'), /hidesOwnTab = \(\) => \(isPhone \|\| isWeb\)/)
})
