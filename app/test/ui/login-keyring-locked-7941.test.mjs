import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createKeyringLock, LOCK_POLL_MS } from '../../ui/lib/account/keyring-lock.mjs'
import { canStart, isLocked, phaseText, PHASES } from '../../ui/lib/account/login.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function desk({ locked = true, unlock = async () => {} } = {}) {
  const st = { locked, calls: [], timers: new Map(), n: 0 }
  const lock = createKeyringLock({
    api: {
      locked: async () => { if (st.locked === 'broken') throw new Error('x'); return st.locked },
      unlock: async () => { st.calls.push('unlock'); await unlock(st) },
    },
    onLocked: () => st.calls.push('locked'),
    onOpen: async () => { st.calls.push('open') },
    every: (fn, ms) => { st.timers.set(++st.n, { fn, ms }); return st.n },
    cancel: id => st.timers.delete(id),
  })
  const tick = async () => { for (const { fn } of [...st.timers.values()]) fn(); await new Promise(r => setImmediate(r)) }
  return { st, lock, tick }
}

test('沒鎖著、或這台沒有這回事：不停、不開計時', async () => {
  for (const locked of [false, null, 'broken']) {
    const { st, lock } = desk({ locked })
    assert.equal(await lock.check(), false)
    assert.deepEqual([st.calls, st.timers.size], [[], 0])
  }
})

test('在別的地方解鎖：下一次查到就接下去，只接一次，計時停掉', async () => {
  const { st, lock, tick } = desk()
  assert.equal(await lock.check(), true)
  assert.equal(await lock.check(), true)
  assert.deepEqual([...st.timers.values()].map(t => t.ms), [LOCK_POLL_MS])
  await tick()
  assert.deepEqual(st.calls, ['locked'])
  st.locked = false
  const [{ fn }] = st.timers.values()
  fn(); fn()
  await new Promise(r => setImmediate(r))
  assert.deepEqual([st.calls, st.timers.size], [['locked', 'open'], 0])
})

test('按解鎖：成功就接下去；按了取消留在原地，可以再按', async () => {
  let allow = false
  const { st, lock } = desk({ unlock: async s => { if (allow) s.locked = false } })
  await lock.check()
  assert.equal(await lock.unlock(), false)
  assert.deepEqual([st.calls, st.timers.size], [['locked', 'unlock'], 1])
  allow = true
  assert.equal(await lock.unlock(), true)
  assert.deepEqual([st.calls, st.timers.size], [['locked', 'unlock', 'unlock', 'open'], 0])
})

test('解鎖出錯：錯誤交給畫面，還是繼續等', async () => {
  const { st, lock } = desk({ unlock: async () => { throw new Error('系統金鑰庫暫時用不了') } })
  await lock.check()
  await assert.rejects(lock.unlock(), /暫時用不了/)
  assert.equal(st.timers.size, 1)
})

test('登入畫面：鎖著時只有說明和解鎖，不給登入按鈕；接著用同一段接回登入', () => {
  for (const p of ['locked', 'unlocking']) {
    assert.ok(PHASES.includes(p) && isLocked(p) && !canStart(p))
    assert.ok(phaseText(p).length > 0)
  }
  assert.ok(!PHASES.filter(p => !['locked', 'unlocking'].includes(p)).some(isLocked))
  const html = read('ui/pages/login/login.html'), js = read('ui/pages/login/login.js')
  const part = html.split('v-else-if="isLocked(phase)"')[1].split('</template>')[0]
  assert.match(part, /@click="unlock">{{ t\('login\.keyring_unlock'\) }}/)
  assert.doesNotMatch(part, /PROVIDERS|start\(/)
  assert.match(js, /if \(await lock\.check\(\)\) return true\n\s+if \(!info\.needs_login \|\| !\(await authApi\.status\(\)/)
  assert.match(js, /const resumed = vm\.resume\(\)/)
  assert.match(js, /phase\.value = 'error'; await lock\.check\(\); return/)
})
