import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TABS } from '../../ui/lib/mobile/mobile.mjs'
import { topOf } from '../../ui/lib/roster/tabs.mjs'
import { narrowRestoreTop, narrowSaveTab, rememberNarrowTab } from '../../ui/lib/roster/narrow-phone-frame.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4291 第 9 項：窄版存的是手機分頁鍵（跟舊手機頁同一個 navTab），讀回來換成清單頁的大分頁', () => {
  const save = (chatShown, tab) => narrowSaveTab(chatShown, topOf(tab))
  assert.equal(save(false, 'node-a'), 'list')
  assert.equal(save(false, 'chats'), 'chats')
  assert.equal(save(false, 'settings'), 'me')
  assert.equal(save(false, 'guide'), 'me')
  assert.equal(save(false, 'notice'), 'notice')
  assert.equal(save(true, 'node-a'), 'chats')
  for (const t of TABS) assert.ok(TABS.includes(narrowSaveTab(false, narrowRestoreTop(t))))
  assert.deepEqual(TABS.map(narrowRestoreTop), ['partners', 'chats', 'settings', 'notice'])
  assert.equal(narrowRestoreTop('page'), 'notice')
  assert.equal(narrowRestoreTop('亂寫'), 'chats')
  assert.equal(narrowRestoreTop(undefined), '')
  assert.equal(narrowRestoreTop(''), '')
  assert.equal(narrowRestoreTop(3), '')
})

test('#4291 第 9 項：開 app 先切回上次的大分頁，之後換分頁就存；沒存過就不動', () => {
  const run = saved => {
    const picks = [], saves = [], watchers = []
    rememberNarrowTab({ saved, now: () => 'x', pick: k => picks.push(k), save: k => saves.push(k), watch: (src, fn) => watchers.push({ src, fn }) })
    return { picks, saves, watchers }
  }
  const a = run('me')
  assert.deepEqual(a.picks, ['settings'])
  assert.deepEqual(a.saves, [])
  assert.equal(a.watchers.length, 1)
  assert.equal(a.watchers[0].src(), 'x')
  a.watchers[0].fn('notice')
  a.watchers[0].fn('')
  assert.deepEqual(a.saves, ['notice'])
  assert.deepEqual(run(undefined).picks, [])
  assert.deepEqual(run('page').picks, ['notice'])
})

test('#4291 第 9 項：清單頁在手機上接上存與還原（走點分頁同一條 pickTop，存進 me 的 navTab）；電腦不接', () => {
  const src = read('pages/list/use-devices-voice.mjs')
  const at = src.indexOf('rememberNarrowTab({')
  assert.ok(at > 0, '沒有接上 rememberNarrowTab')
  const call = src.slice(src.lastIndexOf('\n', at), src.indexOf('\n    })', at))
  assert.match(call, /if \(isPhone\) rememberNarrowTab\(\{/)
  assert.match(call, /saved: savedMe\.navTab/)
  assert.match(call, /pick: pickTop/)
  assert.match(call, /narrowSaveTab\(chatTab\.showing\(\), topOf\(tab\.value\)\)/)
  assert.match(call, /patchWithFallback\(meStore, \{ navTab \}/)
  assert.ok(at > src.indexOf('const pickNarrow = '), 'pickTop 要先定義好才能還原')
})
