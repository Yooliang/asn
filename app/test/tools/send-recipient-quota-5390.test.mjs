import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')
const index = read('supabase/functions/relay/index.ts')
const sendBlock = index.slice(index.indexOf('if (action === "send" && req.method === "POST")'), index.indexOf('// 遠端開視窗'))

test('#5390 寄信的回應附收件夥伴的額度：只在真的寫入並敲過門鈴之後算，重複送來的不重算，信照寄', () => {
  assert.match(index, /import \{ recipientQuota, withRecipientQuota \} from "\.\.\/_shared\/recipient_quota\.ts";/)
  const calls = sendBlock.match(/recipientQuota\(/g) ?? []
  assert.equal(calls.length, 1)
  const at = sendBlock.indexOf('recipientQuota(')
  assert.ok(at > sendBlock.indexOf('for (const t of bellTopicsOf(sent)) await ring(t, MAIL_BELL, { mail: sent.id });'), '門鈴敲過之後才算額度')
  assert.ok(at > sendBlock.indexOf('if (sent?.duplicate === true)'), '重複送來的路徑不重算')
  assert.match(sendBlock, /return json\(done\.status, withRecipientQuota\(done\.body, await recipientQuota\(rpc, me\.id, sent\.id\)\)\);/)
  assert.doesNotMatch(sendBlock.slice(0, at), /409.*quota|quota.*409|quota_ack/, '用完照寄：不擋信、沒有旗標')
})

test('#5390 額度出口的後台函式與額度回應只有四個欄位；資料庫太慢就不帶額度', () => {
  const ts = read('supabase/functions/_shared/recipient_quota.ts')
  assert.match(ts, /timeoutMs = 1500\b/)
  assert.match(ts, /if \(got === "late"\) return null;/)
  assert.match(ts, /rpc\("asn_relay_sent_quota", \{ p_from_node: fromNode, p_msg_id: msgId \}\)/)
  assert.match(ts, /\{ state: d\.state as RecipientQuota\["state"\], window: strOrNull\(d\.window\), resets_at: strOrNull\(d\.resets_at\), read_at: strOrNull\(d\.read_at\) \}/)
  assert.ok(read('supabase/migrations/20261219170000_sent_quota.sql').includes('create or replace function public.asn_relay_sent_quota(p_from_node text, p_msg_id uuid)'))
})
