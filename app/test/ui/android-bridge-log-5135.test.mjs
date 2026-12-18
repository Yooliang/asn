import { test } from 'node:test'
import assert from 'node:assert/strict'
import { androidBridge } from '../../ui/shells/android-bridge.mjs'

const JAVA_THROW = 'Java exception was raised during method invocation'
const thrower = () => { throw new Error(JAVA_THROW) }
const shellWith = methods => ({ AsnAndroid: { vibrate() {}, ...methods } })
const make = methods => {
  const logs = []
  return { logs, bridge: androidBridge(shellWith(methods), { log: m => logs.push(m) }) }
}

test('#5135 外殼方法丟例外：記方法名與例外原文，照舊回空', () => {
  const { logs, bridge } = make({ keepAwake: thrower, relaunch: thrower })
  assert.equal(bridge.keepAwake(true), undefined)
  assert.equal(bridge.relaunch(), undefined)
  assert.deepEqual(logs, [`外殼方法 keepAwake 出錯：Error: ${JAVA_THROW}`, `外殼方法 relaunch 出錯：Error: ${JAVA_THROW}`])
})

test('#5135 推播、通話、念出走同一條：丟例外都有紀錄', () => {
  const { logs, bridge } = make({
    pushState: () => 'granted', pushRequestToken: thrower,
    callAvailable: () => true, callEnd: thrower,
    readAvailable: () => true, readStop: thrower,
  })
  bridge.push.requestToken()
  bridge.call.end()
  bridge.read.stop()
  assert.deepEqual(logs.map(l => l.split('：')[0]), ['外殼方法 pushRequestToken 出錯', '外殼方法 callEnd 出錯', '外殼方法 readStop 出錯'])
})

test('#5135 紀錄不帶參數內容：念的字、匯出路徑不進 log', () => {
  const { logs, bridge } = make({ callAvailable: () => true, callSpeak: thrower, exportFile: thrower })
  bridge.call.speak(7, '明天下午三點跟王經理開會')
  bridge.exportFile('/data/user/0/tw.yooliang.asn/files/報價單.pdf')
  assert.equal(logs.filter(l => l.startsWith('外殼方法 ')).length, 2)
  for (const l of logs) assert.ok(!l.includes('王經理') && !l.includes('報價單'), l)
})

test('#5135 舊外殼沒有這個方法：照舊安靜回空，不記', () => {
  const { logs, bridge } = make({})
  assert.equal(bridge.keepAwake(true), undefined)
  assert.equal(bridge.relaunch(), undefined)
  assert.deepEqual(logs, [])
})

test('#5135 念出的聲音清單看不懂：記解析的原文', async () => {
  const { logs, bridge } = make({ readAvailable: () => true, readVoices: () => '{"voices": [' })
  const r = await bridge.read.voices()
  assert.deepEqual(r.voices, [])
  assert.ok(logs.some(l => l.startsWith('念出：聲音清單看不懂：') && l.length > '念出：聲音清單看不懂：'.length), logs.join('\n'))
})

test('#5135 丟出的不是例外物件：照舊回空，紀錄寫明是什麼，不冒用 Error', () => {
  const odd = Object.create(null)
  const { logs, bridge } = make({ keepAwake: () => { throw 'boom' }, relaunch: () => { throw odd } })
  assert.equal(bridge.keepAwake(true), undefined)
  assert.equal(bridge.relaunch(), undefined)
  assert.deepEqual(logs, ['外殼方法 keepAwake 出錯：丟出的不是例外物件（string）：boom', '外殼方法 relaunch 出錯：丟出的東西轉不成文字（object）'])
})
