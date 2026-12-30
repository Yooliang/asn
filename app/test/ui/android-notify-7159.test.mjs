import test from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_NOTIFY_KEY, BROWSER_NOTIFY_TEXT, createBrowserNotify } from '../../ui/lib/notice/browser-notify.mjs'

const UA = {
  androidChrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

async function turnOn(t, ua) {
  t.mock.getter(globalThis.navigator, 'userAgent', () => ua)
  const kept = new Map()
  let asked = 0
  class N { static permission = 'default'; static async requestPermission() { asked++; N.permission = 'granted'; return 'granted' } }
  const bn = createBrowserNotify({ N: () => N, storage: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) } })
  const before = bn.view()
  await bn.set(true)
  return { before, after: bn.view(), asked, saved: kept.get(BROWSER_NOTIFY_KEY) }
}

test('#7159 安卓 Chrome：一開始就寫不支援、開關打不開、不去問權限', async t => {
  const off = { checked: false, note: BROWSER_NOTIFY_TEXT.unsupported }
  assert.deepEqual(await turnOn(t, UA.androidChrome), { before: off, after: off, asked: 0, saved: '0' })
})

for (const name of ['androidFirefox', 'windowsChrome']) {
  test(`#7159 ${name} 照舊問權限、打得開`, async t => {
    assert.deepEqual(await turnOn(t, UA[name]), { before: { checked: false, note: '' }, after: { checked: true, note: '' }, asked: 1, saved: '1' })
  })
}
