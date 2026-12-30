import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_NOTIFY_KEY, createBrowserNotify } from '../../ui/lib/notice/browser-notify.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const browser = () => {
  const list = new Map(), alerts = []
  class N {
    static permission = 'granted'
    static requestPermission = async () => 'granted'
    constructor(title, { body = '', tag = '', renotify = false } = {}) {
      if (renotify && !tag) throw new TypeError('renotify 要有 tag')
      const replaced = tag !== '' && list.has(tag)
      list.set(tag || Symbol(title), { title, body })
      if (!replaced || renotify) alerts.push(`${title}：${body}`)
    }
    close() {}
  }
  return { N, alerts, left: () => [...list.values()].map(n => `${n.title}：${n.body}`) }
}

const mails = (b, rows) => {
  const notify = createBrowserNotify({ N: () => b.N, storage: { getItem: k => (k === BROWSER_NOTIFY_KEY ? '1' : null), setItem() {}, removeItem() {} } })
  for (const [id, nick, line] of rows) notify.show(notifyPlan({ kind: 'msg', friend: { id, nick }, line }, { caps: capsWeb, browserOn: notify.isOn(), tabHidden: true }).browser)
}

test('#7356 網頁版：同一位夥伴連寄兩封，兩次都提醒，清單裡只留最新一則', () => {
  const b = browser()
  mails(b, [['Q/p_1', '小工', '第一封'], ['Q/p_1', '小工', '第二封']])
  assert.deepEqual(b.alerts, ['小工：第一封', '小工：第二封'])
  assert.deepEqual(b.left(), ['小工：第二封'])
})

test('#7356 網頁版：兩位夥伴各寄一封，各留一則', () => {
  const b = browser()
  mails(b, [['Q/p_1', '小工', '做好了'], ['Q/p_2', '小幫手', '我也好了']])
  assert.deepEqual(b.alerts, ['小工：做好了', '小幫手：我也好了'])
  assert.deepEqual(b.left(), ['小工：做好了', '小幫手：我也好了'])
})
