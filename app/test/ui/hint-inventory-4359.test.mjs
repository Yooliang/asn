import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const golden = name => JSON.parse(fs.readFileSync(path.join(APP, 'test/golden', name), 'utf8'))
const inventory = golden('hint-inventory.json')

function checkGroups(groups, expected, label) {
  const all = Object.values(groups).flat()
  assert.deepEqual(all.filter((v, i) => all.indexOf(v) !== i), [], `${label} 有重複分類`)
  assert.deepEqual([...all].sort(), [...expected].sort(), `${label} 要逐項覆蓋基準、不多不少`)
  return Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length]))
}

test('#4359 盤點對照表逐項覆蓋 hint-classes 與提示清單，數字與基準檔一致', () => {
  const classes = golden('hint-classes.json').classes
  const registry = golden('hint-registry.json')
  const classCounts = checkGroups(inventory.classes, Object.keys(classes), 'hint class')
  assert.equal(Object.values(classCounts).reduce((a, b) => a + b, 0), registry.oldClasses, 'class 總數要等於 hint-registry 基準的 oldClasses')
  const rows = fs.readFileSync(path.join(APP, '../docs/提示清單.md'), 'utf8').split('\n')
    .filter(line => line.startsWith('| 【'))
    .map(line => line.split('|')[1].trim().split('（')[0])
  const registryCounts = checkGroups(inventory.registry, rows, '提示種類')
  assert.equal(rows.length, registry.kinds, '提示清單列數要等於 hint-registry 基準的 kinds')
  assert.equal(Object.values(registryCounts).reduce((a, b) => a + b, 0), registry.kinds)
})
