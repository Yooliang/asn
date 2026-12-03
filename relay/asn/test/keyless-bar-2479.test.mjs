// #2479 C2-2：缺固定編號、沒載入的內建通道舊筆不列成夥伴，電腦版主畫面頂端出橫幅；名冊裡的可以整批移除（先確認），
// 寫在 agents.json 的請本人改檔。手機沒有這條路。兩個元件都用真的 Vue 掛載。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from './helpers/render.mjs'
import { KeylessBar, createKeylessWatch } from '../ui/lib/keyless-bar.mjs'
import { srcModule } from './helpers/rs-module.mjs'; import { jsSource } from './helpers/js-module.mjs'

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const noWait = () => Promise.resolve()
const FAIL = '有些沒移除成功，請再按一次'

// 假的橋：移除要「做兩次狀態讀取」才做完；unfinished＝做完後哪些還在（模擬一份名冊讀不懂）
function fakeBridge({ removable = ['甲', '乙'], config = [], unfinished = null } = {}) {
  const b = { removable, config, left: 0, fail: false, calls: [] }
  const snap = () => ({ keyless: { removable: b.removable, config: b.config }, keyless_removing: b.left > 0, keyless_remove_fail: b.fail })
  b.status = async () => snap()
  b.remove = async (...args) => { b.calls.push(args); b.left = 2; return snap() }
  b.delay = async () => {
    b.left = Math.max(0, b.left - 1)
    if (b.left === 0) { b.fail = unfinished !== null; b.removable = unfinished ?? [] }
  }
  return b
}
const view = st => ({ removable: [...st.removable], config: [...st.config], removing: st.removing, failed: st.failed })
const NOTHING = { removable: [], config: [], removing: false, failed: false }

test('_2479_c2_橫幅清單照橋回報_取不到或沒有欄位就什麼都沒有', async () => {
  const b = fakeBridge({ config: ['丙'] })
  const w = createKeylessWatch({ status: b.status, remove: b.remove, delay: noWait })
  assert.deepEqual(view(w.st), NOTHING)
  await w.refresh()
  assert.deepEqual(view(w.st), { removable: ['甲', '乙'], config: ['丙'], removing: false, failed: false })
  for (const status of [async () => { throw new Error('沒有這個指令') }, async () => ({ running: true })]) {
    const old = createKeylessWatch({ status, remove: b.remove, delay: noWait })
    await old.refresh()
    assert.deepEqual(view(old.st), NOTHING)
  }
})

test('_2479_c2_移除指令不帶參數_進行中再按與定時讀取都不干擾_做完清單收掉', async () => {
  const b = fakeBridge()
  let during = null
  const w = createKeylessWatch({
    status: b.status, remove: b.remove,
    delay: async () => {
      // 定時讀取剛好撞上：不能把按鈕提早放開
      await w.refresh()
      during ??= view(w.st)
      await b.delay()
    },
  })
  await w.refresh()
  const first = w.remove()
  assert.equal(w.st.removing, true)
  await Promise.all([first, w.remove(), w.remove()])
  assert.deepEqual(b.calls, [[]], '只送一次、沒有參數')
  assert.equal(during?.removing, true)
  assert.deepEqual(view(w.st), NOTHING)
})

test('_2479_c2_要求還沒送到橋時撞上定時讀取_按鈕不提早放開', async () => {
  const b = fakeBridge()
  const waiting = []
  const w = createKeylessWatch({ status: b.status, delay: b.delay, remove: async () => { await new Promise(r => waiting.push(r)); return b.remove() } })
  await w.refresh()
  const first = w.remove()
  await w.refresh()   // 橋還沒收到要求：讀到的是「沒有在移除」
  assert.equal(w.st.removing, true)
  const second = w.remove()
  waiting.forEach(r => r())
  await Promise.all([first, second])
  assert.equal(b.calls.length, 1)
})

test('_2479_c2_移除沒全部成功或要求沒送到_講沒成功_按鈕放開可再按', async () => {
  const half = fakeBridge({ unfinished: ['乙'] })
  const w = createKeylessWatch({ status: half.status, remove: half.remove, delay: half.delay })
  await w.refresh()
  await w.remove()
  assert.deepEqual(view(w.st), { removable: ['乙'], config: [], removing: false, failed: true })
  await w.remove()
  assert.equal(half.calls.length, 2, '放開後可以再按')
  const b = fakeBridge()
  const down = createKeylessWatch({ status: b.status, remove: async () => { throw new Error('收發信功能目前沒有在運作') }, delay: noWait })
  await down.refresh()
  await down.remove()
  assert.deepEqual(view(down.st), { removable: ['甲', '乙'], config: [], removing: false, failed: true })
})

const mounted = async (props, run) => {
  const m = mountComponent(KeylessBar, Vue => Vue.reactive({ ...props }))
  try { await run(m) } finally { m.unmount() }
}
const text = m => m.find('.asn-note-text')?.innerHTML.replace(/<!--.*?-->/g, '').split(/<br\s*\/?>/)
const button = m => m.find('.asn-note-action button')

test('_2479_c2_橫幅寫幾個與名字_名冊與手寫去重_手寫的請改檔', { timeout: 10000 }, async () => {
  await mounted({ removable: ['甲', '乙', '甲'], config: ['丙', '乙'] }, async m => {
    assert.deepEqual(text(m), ['有 3 個舊的內建通道夥伴要重新建立：甲、乙、丙。請移除後開新夥伴。', '丙、乙 寫在 agents.json，請改 agents.json'])
    const note = m.find('.asn-note')
    assert.ok(note.className.includes('asn-note-warn') && note.className.includes('asn-note-banner'))
    assert.equal(button(m)?.textContent.trim(), '移除全部舊筆')
  })
  await mounted({ removable: [], config: [] }, async m => {
    assert.equal(!!m.find('.asn-note'), false, '沒有舊筆就不顯示')
    assert.equal(!!m.find('.asn-confirm'), false)
  })
})

test('_2479_c2_只有手寫舊筆時沒有按鈕_不叫人移除', { timeout: 10000 }, async () => {
  await mounted({ removable: [], config: ['丙'] }, async m => {
    assert.deepEqual(text(m), ['有 1 個舊的內建通道夥伴要重新建立：丙。', '丙 寫在 agents.json，請改 agents.json'])
    assert.equal(!!m.find('button'), false)
    assert.ok(m.find('.asn-note').className.includes('asn-note-info'), '沒有動作就不用警告樣式')
  })
})

test('_2479_c2_按移除先確認寫明幾筆_取消不動_確定才送出一次', { timeout: 10000 }, async () => {
  await mounted({ removable: ['甲', '乙', '甲'], config: ['丙'] }, async m => {
    await m.trigger(button(m), 'click')
    assert.equal(m.find('.asn-confirm-text')?.textContent, '要移除 3 筆舊的內建通道夥伴嗎？移除後要另外開新夥伴。')
    assert.deepEqual(m.emitted('remove'), [], '還沒確認')
    await m.trigger(m.findByText('取消'), 'click')
    assert.equal(!!m.find('.asn-confirm'), false)
    assert.deepEqual(m.emitted('remove'), [])
    await m.trigger(button(m), 'click')
    const yes = m.findByText('移除全部舊筆', '.asn-confirm button')
    assert.ok(yes?.className.includes('st-danger'), '不可復原的動作')
    await m.trigger(yes, 'click')
    assert.deepEqual(m.emitted('remove'), [[]])
    assert.equal(!!m.find('.asn-confirm'), false)
  })
})

test('_2479_c2_移除中按鈕變灰寫移除中_沒成功講白話且可再按', { timeout: 10000 }, async () => {
  await mounted({ removable: ['甲'], removing: true }, async m => {
    assert.equal(button(m)?.textContent.trim(), '移除中…')
    assert.equal(button(m).disabled, true)
  })
  await mounted({ removable: [], config: [], failed: true }, async m => {
    assert.deepEqual(text(m), [FAIL])
    assert.equal(button(m)?.disabled, false)
    await m.trigger(button(m), 'click')
    assert.equal(m.find('.asn-confirm-text')?.textContent, '上次移除沒成功，要再試一次嗎？', '沒有舊筆可移除、只是上次沒成功時，確認句不提筆數')
    await m.trigger(m.findByText('移除全部舊筆', '.asn-confirm button'), 'click')
    assert.deepEqual(m.emitted('remove'), [[]])
  })
})

test('_2479_c2_只有電腦版掛橫幅_指令有登記且不帶參數', () => {
  const html = read('ui/list.html')
  assert.match(html, /<keyless-bar :removable="keyless\.removable" :config="keyless\.config" :removing="keyless\.removing" :failed="keyless\.failed" @remove="removeKeyless"><\/keyless-bar>/)
  assert.ok(html.indexOf('<partner-sync-bar') < html.indexOf('<keyless-bar') && html.indexOf('<keyless-bar') < html.indexOf('class="upd-bar"'), '放在既有橫幅帶裡')
  assert.doesNotMatch(read('ui/m.html') + read('ui/m.js'), /keyless|bridge_remove_keyless/i)
  const js = jsSource('ui/list.js')
  assert.match(js, /app\.component\('keyless-bar', KeylessBar\)/)
  assert.match(js, /void keylessWatch\.refresh\(\)\n  setInterval/)
  assert.match(js, /setInterval\(\(\) => void keylessWatch\.refresh\(\), 60_000\)/)
  assert.match(js, /remove: \(\) => bridgeApi\.removeKeyless\(\)/)
  assert.match(js, /keyless, removeKeyless, /)
  assert.match(read('ui/lib/tauri.mjs'), /removeKeyless: \(\) => invoke\('bridge_remove_keyless'\),/)
  const lib = srcModule('lib.rs')
  assert.match(lib, /fn bridge_remove_keyless\(m: State<'_, bridge::Manager>\) -> Result<bridge::Status, String>/)
  assert.match(lib, /bridge_retry_partner_sync, bridge_remove_keyless, /)
  const mod = srcModule('bridge/mod.rs')
  for (const field of ['pub keyless: engines::KeylessList', 'pub keyless_removing: bool', 'pub keyless_remove_fail: bool']) assert.ok(mod.includes(field), field)
})

test('_2479_c2_範本的每個工作者都有固定編號_彼此不同', () => {
  const ex = JSON.parse(read('../shared/agents.example.json'))
  assert.ok(ex.workers.length >= 3, '前提：讀得到範本的工作者')
  const ids = ex.workers.map(w => w.worker_id)
  assert.ok(ids.every(id => typeof id === 'string' && id.trim()), JSON.stringify(ids))
  assert.equal(new Set(ids).size, ids.length)
  assert.match(ex._說明, /worker_id/)
})
