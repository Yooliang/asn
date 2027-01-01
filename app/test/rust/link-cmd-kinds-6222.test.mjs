import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LINK_ASKS, LINK_COMMANDS } from '../../../supabase/functions/_shared/link_push.ts'

const KINDS = [...LINK_COMMANDS, ...LINK_ASKS]

test('#6222 #6223 #6224 後台的指令、當場問登入狀態（#6956）與本機認得的種類是同一份，各自只叫醒一個迴圈；開新夥伴與夥伴操作由橋去領、來問在線的由在線回報自己接（#8821）', () => {
  const bell = fs.readFileSync(new URL('../../src-tauri/src/mailroom/bell.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const body = bell.split('fn command_action(')[1].split('\n}\n')[0]
  const known = [...body.matchAll(/"(\w+)" => BellAction::(\w+)/g)].map(m => [m[1], m[2]])
  const byBridge = [...bell.split('fn ring_actions(')[1].split('\n}\n')[0].matchAll(/\(None, ((?:"\w+"(?: \| )?)+)\) => vec!\[\],/g)].flatMap(m => [...m[1].matchAll(/\w+/g)].map(k => k[0]))
  assert.deepEqual(byBridge.sort(), ['launch', 'partner_op'])
  const run = fs.readFileSync(new URL('../../src-tauri/src/mailroom/link_run.rs', import.meta.url), 'utf8')
  const byPresence = /const PRESENCE_ASK: &str = "(\w+)"/.exec(run)[1]
  const byDoing = /const DOING_ASK: &str = "(\w+)"/.exec(fs.readFileSync(new URL('../../src-tauri/src/mailroom/link_doing.rs', import.meta.url), 'utf8'))[1]
  assert.deepEqual([...known.map(([k]) => k), ...byBridge, byPresence, byDoing].sort(), [...KINDS].sort())
  assert.equal(new Set(known.map(([, a]) => a)).size, known.length)
})
