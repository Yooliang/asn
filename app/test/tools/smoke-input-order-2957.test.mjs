// #2957 冒煙的手指滑動偶發失敗（「Must send a TouchStart first to start a new touch.」）：
// 探測送出手勢後只等固定時間就送下一次，機器忙的時候上一次手指還沒放開，上一次的放開會把下一次的手指一起收掉。
// 這支不開瀏覽器：偵錯協定用假的 send／事件，假的 send 跟瀏覽器一樣，手指沒按下就移動會丟同一句錯。
import test from 'node:test'
import assert from 'node:assert/strict'
import { listenSmokePage } from '../smoke/smoke-input.mjs'
import { realJs } from '../smoke/smoke-probe-js.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

test('#2957 冒煙：上一個手勢做完才做下一個，做完回報給頁面', async () => {
  let fire, down = false
  const sent = [], errors = []
  const cdp = { on: fn => { fire = fn; return () => {} } }
  const S = async (method, params) => {
    if (params.type === 'touchMove' && !down) throw new Error('Must send a TouchStart first to start a new touch.')
    if (params.type === 'touchStart') down = true
    if (params.type === 'touchEnd') down = false
    sent.push(params.type ?? params.expression ?? method)
  }
  listenSmokePage(cdp, 's', S, { errors, SMOKE_FILES: '', chooserWaiters: [] })
  const press = done => fire({ sessionId: 's', method: 'Runtime.bindingCalled', params: { name: '__smokeInput', payload: JSON.stringify({ gesture: [100, 400, 0, -28], done }) } })

  press(1)
  await waitFor(() => sent.filter(x => x === 'touchMove').length >= 3, { what: '第一個手勢滑到一半' })
  press(2)   // 上一個還沒放開，探測就送了下一個
  await waitFor(() => errors.length || sent.includes('globalThis.__smokeDone = 2'), { what: '第二個手勢做完' })

  const one = done => ['Emulation.setTouchEmulationEnabled', 'touchStart', ...Array(10).fill('touchMove'), 'touchEnd', `globalThis.__smokeDone = ${done}`]
  assert.deepEqual(errors, [])
  assert.deepEqual(sent, [...one(1), ...one(2)])
})

test('#2957 冒煙：探測的 real() 固定等完、那一次還沒做完就再等到做完', async () => {
  const page = { sent: [], __smokeInput: s => page.sent.push(JSON.parse(s)) }
  const naps = []
  const sleep = async ms => { naps.push(ms); if (naps.length === 3) page.__smokeDone = page.sent[0].done }
  const real = new Function('globalThis', 'sleep', `${realJs(450)} return real`)(page, sleep)

  await real({ gesture: [100, 400, 0, -28] })
  assert.deepEqual(naps, [450, 50, 50], '做完就停，不多等')

  page.__smokeDone = 2
  await real({ click: [1, 1] }, 200)
  assert.deepEqual(naps.slice(3), [200], '已經做完：只等呼叫端指定的時間')
  assert.deepEqual(page.sent.map(r => r.done), [1, 2], '每一次的編號不同')
})
