import test from 'node:test'
import assert from 'node:assert/strict'
import { noticePage } from '../helpers/notice-page-rig.mjs'

test('#8658 電腦：寬的視窗點一則就算看過一則，篩掉的寫出來；拉窄後照同一個篩選，沒顯示的一樣不算看過', async () => {
  const p = await noticePage({ notices: [[1, 'login', '登入失效'], [2, 'quota', '額度用完'], [3, 'quota', '又用完']], unread: 3, width: 1200 })
  const { narrowColumn } = await import('../../ui/pages/list/core-roster.mjs')
  const rows = () => p.all('.nt-row').map(e => [e.querySelector('.b-nick').textContent, e.classList.contains('nt-unread')])
  const hint = () => p.all('.asn-notice-feed .nt-hidden').map(e => e.textContent.trim())
  await p.click(p.page.doc.querySelector('.ttab-notice'))
  assert.deepEqual([rows(), hint()], [[['又用完', true], ['額度用完', true], ['登入失效', true]], []])

  await p.click(p.all('.nt-row')[1])
  assert.deepEqual([rows(), p.unread(), p.told().length], [[['又用完', true], ['額度用完', false], ['登入失效', true]], 2, 1])
  await p.click(p.byText('.nt-chip', '額度'))
  assert.deepEqual([rows(), hint()], [[['又用完', true], ['額度用完', false]], ['有 1 則新通知不在這一類，還沒顯示全部顯示']])
  await p.refocus()
  assert.deepEqual([rows(), p.unread()], [[['又用完', false], ['額度用完', false]], 1], '回到視窗：清單上看得到的算看過，篩掉的還是未讀')
  await p.arrive([4, 'device_key', '有別台設備第一次連到這台'])
  assert.deepEqual([p.unread(), hint()], [2, ['有 2 則新通知不在這一類，還沒顯示全部顯示']])

  p.page.win.innerWidth = 420
  p.page.win.dispatchEvent(new p.page.win.Event('resize'))
  await p.settle()
  assert.equal(narrowColumn(), 'chat')
  await p.refocus()
  assert.equal(p.unread(), 2, '窄版停在通知內容：回到前景也不會把篩掉的標成看過')
  const inPage = s => p.all(`.nsw-pg[data-page="notice"] ${s}`)
  await p.click(p.page.doc.querySelector('.m-tabs button[data-tab="notice"]'))
  await p.refocus()
  assert.deepEqual([p.unread(), inPage('.nt-hidden').map(e => e.textContent.trim())], [2, ['有 2 則新通知不在這一類，還沒顯示全部顯示']])
  await p.click(inPage('.nt-hidden button')[0])
  assert.deepEqual([p.unread(), inPage('.nt-hidden').length, p.told().length], [0, 0, 4])
})
