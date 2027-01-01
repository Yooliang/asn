import test from 'node:test'
import assert from 'node:assert/strict'
import { noticePage } from '../helpers/notice-page-rig.mjs'

test('#8658 手機通知頁：開著篩選時來了別類的，紅點還在、寫出有幾則沒顯示，按一下就全部顯示並算看過', async () => {
  const p = await noticePage({ notices: [[1, 'quota', '額度用完']], unread: 1, width: 390, phone: true })
  const inPage = s => p.all(`.nsw-pg[data-page="notice"] ${s}`)
  const tab = key => p.page.doc.querySelector(`.m-tabs button[data-tab="${key}"]`)
  const shows = text => inPage('.msg').some(e => e.textContent.includes(text))
  const hint = () => inPage('.nt-hidden').map(e => e.textContent.trim())
  const dot = () => tab('notice').querySelector('.red') !== null
  const filter = () => p.click(inPage('.m-notice-filter')[0])

  await p.click(tab('notice'))
  assert.deepEqual([p.unread(), dot(), hint(), p.told().length], [0, false, [], 1])
  await filter(); await p.click(p.byText('.nt-chip', '額度')); await filter()
  await p.click(tab('chats'))
  await p.arrive([2, 'login', '登入失效'])
  assert.deepEqual([p.unread(), dot()], [1, true])
  await p.click(tab('notice')); await p.refocus()
  assert.deepEqual([shows('登入失效'), p.unread(), dot(), hint(), p.told().length], [false, 1, true, ['有 1 則新通知不在這一類，還沒顯示全部顯示'], 1])

  await p.arrive([3, 'login', '又登入失效'], [4, 'quota', '又用完'])
  assert.deepEqual([shows('又用完'), shows('又登入失效'), p.unread(), hint()], [true, false, 2, ['有 2 則新通知不在這一類，還沒顯示全部顯示']])
  await p.click(inPage('.nt-hidden button')[0])
  assert.deepEqual([shows('登入失效'), shows('又登入失效'), p.unread(), dot(), hint(), p.told().length], [true, true, 0, false, [], 4])
  assert.equal(inPage('.m-notice-filter')[0].classList.contains('on'), false)
})
