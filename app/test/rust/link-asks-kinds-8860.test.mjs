import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LINK_COMMANDS } from '../../../supabase/functions/_shared/link_push.ts'

const read = rel => fs.readFileSync(new URL(`../../src-tauri/src/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#8860 電腦等通知的種類，字跟後台會推的同一份；開新夥伴與夥伴管理由 #8821 補上', () => {
  const body = read('mailroom/link_asks.rs').split('fn kind(self)')[1].split('\n    }\n')[0]
  const kinds = [...body.matchAll(/=> "(\w+)"/g)].map(m => m[1])
  assert.equal(kinds.length, 6)
  const notYet = kinds.filter(k => !LINK_COMMANDS.includes(k)).sort()
  assert.ok(notYet.length === 0 || notYet.join() === 'launch,partner_op', notYet.join())
})
