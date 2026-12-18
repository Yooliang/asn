import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DESKTOP_ONLY_METHODS } from '../../ui/shells/transports.mjs'

const DOC = fileURLToPath(new URL('../../../docs/唯一出口.md', import.meta.url))
const NUMERALS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']

function desktopOnlyInDoc(doc) {
  const rows = doc.split('\n').filter(l => l.startsWith('| 依平台能力挑傳輸'))
  if (rows.length !== 1) throw new Error(`docs/唯一出口.md 要正好有一列「依平台能力挑傳輸」，現在 ${rows.length} 列`)
  const m = /電腦專屬的放 `desktopOnly`.*?目前(\S{1,3})組：(.*?)，名單頁經/.exec(rows[0])
  if (!m) throw new Error('「依平台能力挑傳輸」那一列找不到「電腦專屬的放 `desktopOnly`…目前幾組：…，名單頁經」這段')
  const groups = {}
  for (const g of m[2].matchAll(/`(\w+)`（[^：（）]*：([^（）]*)）/g)) groups[g[1]] = [...g[2].matchAll(/`(\w+)`/g)].map(x => x[1])
  return { count: m[1], groups }
}

const sorted = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [...new Set(v)].sort()]))

test('#5232 唯一出口「依平台能力挑傳輸」列出的電腦專屬組與方法，和 DESKTOP_ONLY_METHODS 一字不差', () => {
  const { count, groups } = desktopOnlyInDoc(fs.readFileSync(DOC, 'utf8'))
  assert.deepEqual(sorted(groups), sorted(DESKTOP_ONLY_METHODS), 'docs/唯一出口.md 的 desktopOnly 方法清單跟 app/ui/shells/transports.mjs 的 DESKTOP_ONLY_METHODS 不一致：刪掉的方法要從文件拿掉，新加的方法要寫進文件')
  assert.equal(count, NUMERALS[Object.keys(DESKTOP_ONLY_METHODS).length], '文件寫的組數要跟實際組數一樣')
})

test('#5232 守門真的會紅：文件多寫一個已刪的方法、少寫一個現有方法、組數寫錯都抓得到', () => {
  const doc = fs.readFileSync(DOC, 'utf8')
  const real = sorted(DESKTOP_ONLY_METHODS)
  const added = desktopOnlyInDoc(doc.replace('`partnerNotices`、', '`partnerNotices`、`partnerPermissionPrompt`、'))
  assert.notDeepEqual(sorted(added.groups), real, '加回 partnerPermissionPrompt')
  assert.ok(added.groups.partnerNotice.includes('partnerPermissionPrompt'))
  const dropped = desktopOnlyInDoc(doc.replace('`termEnvNotice`）', '）').replace('、）', '）'))
  assert.notDeepEqual(sorted(dropped.groups), real, '少寫 termEnvNotice')
  assert.equal(desktopOnlyInDoc(doc.replace(/目前\S{1,3}組：/, '目前七組：')).count, '七')
})
