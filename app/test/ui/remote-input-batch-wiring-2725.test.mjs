// #2725：換帳號的選單上，手機打一句話、字和 Enter 分兩批到，Enter 不能交出去（會按到「離開」關掉視窗）。
// 靠的是上一批留下的狀態帶進守門、再記回來。接這條線的幾行在共用的 port（live_port.rs），讀原始碼守。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const lib = fs.readFileSync(new URL('../../src-tauri/src/view/live_port.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const wiring = src => ({
  carried: src.includes('launch::term::guard_batch(guard, &batch, self.after_text)'),
  stored: JSON.stringify(src.match(/self\.after_text\s*=[^=;][^;]*;/g)) === JSON.stringify(['self.after_text = guarded.after_text;']),
  delivered: /for \(k, d\) in keys\.iter\(\)\.zip\(&guarded\.send\) \{\s*let Some\(d\) = d\.as_deref\(\) else \{ continue \};/.test(src),
})

test('#2725 遠端打字接線：上一批的狀態帶進守門又記回來，交的是守門回的那一顆', () => {
  assert.deepEqual(wiring(lib), { carried: true, stored: true, delivered: true })
})

test('#2725 接線守門抓得到：寫死 false、沒記回來、事後清掉、交原始按鍵', () => {
  const broken = (from, to) => {
    assert.ok(lib.includes(from), `原始碼裡要有：${from}`)
    return wiring(lib.replace(from, to))
  }
  const store = 'self.after_text = guarded.after_text;'
  assert.equal(broken('&batch, self.after_text)', '&batch, false)').carried, false)
  assert.equal(broken(store, '').stored, false)
  assert.equal(broken(store, `${store} self.after_text = false;`).stored, false)
  assert.equal(broken('let Some(d) = d.as_deref() else { continue };', 'let d = k.d.as_str();').delivered, false)
})
