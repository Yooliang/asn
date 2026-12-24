import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LINK_COMMANDS } from '../../../supabase/functions/_shared/link_push.ts'

test('#6222 #6223 #6224 後台的六種指令與本機認得的種類是同一份，各自只叫醒一個迴圈', () => {
  const bell = fs.readFileSync(new URL('../../src-tauri/src/mailroom/bell.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const body = bell.split('fn command_action(')[1].split('\n}\n')[0]
  const known = [...body.matchAll(/"(\w+)" => BellAction::(\w+)/g)].map(m => [m[1], m[2]])
  assert.deepEqual(known.map(([k]) => k).sort(), [...LINK_COMMANDS].sort())
  assert.equal(new Set(known.map(([, a]) => a)).size, LINK_COMMANDS.length)
})
