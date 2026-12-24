import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { api, cfg, need } from './lib.mjs'

const ok = (name, pass, note = '') => { console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${note ? '  ' + note : ''}`); if (!pass) process.exitCode = 1 }
try { need() } catch (e) { console.error(e.message); process.exit(e.code ?? 2) }
try { const w = await api('whoami'); ok('whoami 200', w.node === cfg.node, `node=${w.node}`) } catch (e) { ok('whoami 200', false, e.message); process.exit(1) }
try {
  const l = await api('list'); const me = (l.members ?? []).find(m => m.id === cfg.node)
  ok('名單上看得到自己且在線', !!me?.online, me ? `agents=${(me.agents ?? []).map(a => a.name).join('、') || '（尚無，roster 可能沒權限或還沒回報）'}` : '不在名單')
} catch (e) { ok('list', false, e.message) }
const self = spawnSync(process.execPath, [fileURLToPath(new URL('./send.mjs', import.meta.url)), '--to', cfg.node, '--body', 'x', '--no-reply'], { encoding: 'utf8' })
ok('自己寄給自己被擋', self.status === 1, `exit=${self.status}`)
let log = ''; try { log = fs.readFileSync(cfg.log, 'utf8') } catch {}
ok('recv 記錄有 whoami', /whoami node=/.test(log))
const bellLines = log.split('\n').filter(l => /doorbell joined|no anon key|doorbell down/.test(l))
ok('門鈴 joined（官網公開設定也讀不到 anon 時改確認最後一行是 no anon key）', /doorbell joined/.test(bellLines.at(-1) ?? '') || /no anon key/.test(bellLines.at(-1) ?? ''), bellLines.at(-1) ?? 'log 裡沒有門鈴紀錄')
