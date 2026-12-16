import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as fixtures from '../smoke/smoke-fixtures.mjs'
import { SIDE_FOLD_BELOW, SINGLE_PANE_BELOW, autoFoldSide } from '../../ui/lib/roster/merge.mjs'

const testDir = fileURLToPath(new URL('..', import.meta.url))

const sourcesOutsideFixtures = () => {
  const out = []
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (p.endsWith('.mjs') && path.basename(p) !== 'smoke-fixtures.mjs') out.push(fs.readFileSync(p, 'utf8'))
    }
  }
  walk(testDir)
  return out.join('\n')
}

const probeEntries = () => Object.entries(fixtures)
  .filter(([name, v]) => name.endsWith('_PROBES') && v && typeof v === 'object')
  .flatMap(([name, v]) => Object.keys(v).map(key => `${name}.${key}`))

test('#4314 冒煙夾具的每個探針子項，都至少有一個場景或測試在用', () => {
  const entries = probeEntries()
  assert.ok(entries.length >= 20, `應該讀得到夾具的探針子項，現在只有 ${entries.length} 個`)
  const src = sourcesOutsideFixtures()
  const unused = entries.filter(e => !new RegExp(`\\b${e.replace('.', '\\.')}\\b`).test(src))
  assert.deepEqual(unused, [], `smoke-fixtures.mjs 有沒人用的探針子項：${unused.join('、')}；場景刪掉或門檻改了之後，只給它們用的夾具要一起刪`)
})

test('#4314 雙窗格寬度下大頭貼欄不會自動收起，不留量不到的組合', () => {
  assert.ok(SIDE_FOLD_BELOW <= SINGLE_PANE_BELOW, `自動收起門檻 ${SIDE_FOLD_BELOW} 已高於單窗格門檻 ${SINGLE_PANE_BELOW}，「雙窗格又自動收起」變成量得到的組合，要把對應場景與夾具補回來`)
  assert.equal(autoFoldSide({ mode: 'merged', width: SINGLE_PANE_BELOW }), false)
})
