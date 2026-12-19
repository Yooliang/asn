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

function registryClass(position, status) {
  if (status === '原生') return '不納入-原生'
  if (/[A-F]/.test(position)) return status === '已搬' ? '已搬待刪' : '六處待搬'
  if (position.startsWith('元件內')) return '不納入-元件內'
  if (position.startsWith('按鈕狀態')) return '不納入-按鈕'
  if (position.startsWith('規範外')) return '不納入-規範外'
  return null
}

test('#4359 盤點對照表逐項覆蓋 hint-classes 與提示清單，數字與基準檔一致', () => {
  const classes = golden('hint-classes.json').classes
  const registry = golden('hint-registry.json')
  const classCounts = checkGroups(inventory.classes, Object.keys(classes), 'hint class')
  assert.equal(Object.values(classCounts).reduce((a, b) => a + b, 0), registry.oldClasses, 'class 總數要等於 hint-registry 基準的 oldClasses')
  const rows = fs.readFileSync(path.join(APP, '../docs/提示清單.md'), 'utf8').split('\n')
    .filter(line => line.startsWith('| 【'))
    .map(line => {
      const cells = line.split('|').map(s => s.trim())
      return { name: cells[1].split('（')[0], position: cells[3], status: cells[cells.length - 2] }
    })
  const registryCounts = checkGroups(inventory.registry, rows.map(r => r.name), '提示種類')
  assert.equal(rows.length, registry.kinds, '提示清單列數要等於 hint-registry 基準的 kinds')
  assert.equal(Object.values(registryCounts).reduce((a, b) => a + b, 0), registry.kinds)
  const derived = {}
  for (const row of rows) {
    const group = registryClass(row.position, row.status)
    assert.notEqual(group, null, `提示清單「${row.name}」位置「${row.position}」狀態「${row.status}」推不出分類，先定規則再入基準`)
    derived[row.name] = group
  }
  const filed = Object.fromEntries(Object.entries(inventory.registry).flatMap(([group, names]) => names.map(name => [name, group])))
  assert.deepEqual(filed, derived, 'registry 分類要照提示清單的位置與狀態欄機械推導：原生歸不納入-原生；位置含 A～F 且已搬歸已搬待刪、未搬或部分歸六處待搬；其餘照位置欄歸不納入')
})

test('#4366 選項框自己畫面裡的警示與小字三個 class 歸不納入-元件內，不算待搬', () => {
  for (const name of ['m-hold-tip', 'm-perm-warn', 'm-perm-warn-h']) {
    assert.ok(inventory.classes['不納入-元件內'].includes(name), `${name} 要在不納入-元件內`)
    assert.ok(!inventory.classes['六處待搬'].includes(name), `${name} 不該在六處待搬`)
  }
})

test('#4366 舊 class 層沒有待搬：older-note、op-strip、term-view-ask 是元件自己的畫面，歸不納入-元件內', () => {
  assert.deepEqual(inventory.classes['六處待搬'], [])
  for (const name of ['older-note', 'op-strip', 'term-view-ask']) {
    assert.ok(inventory.classes['不納入-元件內'].includes(name), `${name} 要在不納入-元件內`)
  }
})
