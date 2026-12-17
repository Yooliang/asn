import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { createHangUpOnBack } from '../../ui/lib/mobile/phone-call.mjs'

function rig({ narrow = false, phone = true } = {}) {
  const stack = [null]
  let at = 0, pop = () => {}
  const go = n => { const to = at + n; if (to < 0 || to >= stack.length) return false; at = to; pop(stack[at]); return true }
  const history = {
    get state() { return stack[at] },
    get depth() { return at },
    pushState: s => { stack.splice(at + 1, stack.length, s); at++ },
    replaceState: s => { stack[at] = s },
    back: () => go(-1),
    forward: () => go(1),
    go,
  }
  const env = { narrow, sheet: '', chat: 0, list: 0 }
  const back = createNarrowBack({
    history, isNarrow: () => env.narrow, column: () => (env.narrow ? 'chat' : ''), hasChat: () => true,
    showList: () => env.list++, showChat: () => env.chat++, setSheet: s => { env.sheet = s }, phone: () => phone,
  })
  const hang = createHangUpOnBack({ history, blocked: () => env.sheet !== '' || back.busy(), ensureRecord: () => back.hold(), restores: () => env.narrow })
  pop = state => { if (hang.swallow()) return; back.onPop(state) }
  return { history, env, back, hang }
}

test('#3186 寬版手機：抽屜記一筆返回記錄，按返回只收抽屜', () => {
  const r = rig()
  assert.equal(r.back.pushSheet('usage'), true)
  assert.equal(r.env.sheet, 'usage')
  assert.equal(r.history.depth, 1)
  r.history.back()
  assert.equal(r.env.sheet, '')
  assert.equal(r.history.depth, 0)
  assert.equal(r.env.list, 0)
})

test('#3186 寬版電腦：沒有返回鍵，不記抽屜也不記通話', () => {
  const r = rig({ phone: false })
  assert.equal(r.back.pushSheet('usage'), false)
  r.hang.hold(() => {})
  assert.equal(r.history.depth, 0)
})

test('#3186 寬版手機：開聊天不壓欄位記錄', () => {
  const r = rig()
  r.back.enter()
  assert.equal(r.history.depth, 0)
})

test('#3186 寬版手機：通話中按返回＝掛斷，之後不留按了沒反應的一筆', () => {
  const r = rig()
  let hung = 0
  const release = r.hang.hold(() => { hung++; release() })
  assert.equal(r.history.depth, 1)
  r.history.back()
  assert.equal(hung, 1)
  assert.equal(r.history.depth, 0)
})

test('#3186 寬版手機：按鈕掛斷後收掉通話那一筆', () => {
  const r = rig()
  let hung = 0
  const release = r.hang.hold(() => hung++)
  release()
  assert.equal(r.history.depth, 0)
  assert.equal(r.back.busy(), false)
  assert.equal(hung, 0)
})

test('#3186 寬版手機：通話中開著抽屜，返回先收抽屜、再按才掛斷', () => {
  const r = rig()
  let hung = 0
  const release = r.hang.hold(() => { hung++; release() })
  assert.equal(r.back.pushSheet('relogin'), true)
  r.history.back()
  assert.equal(r.env.sheet, '')
  assert.equal(hung, 0)
  r.history.back()
  assert.equal(hung, 1)
  assert.equal(r.history.depth, 0)
})

test('#3186 窄版手機通話返回照舊：掛斷後留在對話、記錄還在', () => {
  const r = rig({ narrow: true })
  let hung = 0
  const release = r.hang.hold(() => { hung++; release() })
  r.history.back()
  assert.equal(hung, 1)
  assert.equal(r.history.depth, 1)
  assert.equal(r.env.list, 0)
})

test('#3186 清單頁把手機身分與通話記錄接上', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /phone: \(\) => isPhone,\r?\n\}\)/)
  assert.match(src, /ensureRecord: \(\) => narrowBack\.hold\(\), restores: \(\) => narrowNow\(\)\.narrow/)
})
