import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { markdownPlainText } from '../../app/ui/lib/chat/markdown.mjs'
import { composeReply, quoteShown, replyTarget, splitQuote } from '../../app/ui/lib/chat/reply-quote.mjs'
import { roomLog } from '../../app/ui/lib/mobile/mobile-rooms.mjs'

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const DIR = new URL('../migrations/', import.meta.url)
const text = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n')
const latest = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort().filter(f => text(f).includes('create or replace function relay.room_quote(')).at(-1)
const quoteSql = /create or replace function relay\.room_quote\([\s\S]*?\$function\$;/.exec(text(latest))[0]

async function excerpts(bodies) {
  const db = track(new PGlite())
  await db.exec(`create schema relay;
    create table relay.room_messages(room_id text, seq bigint, from_member text, from_kind text, trust text, body text);
    create function relay.room_ext_key(text, text, uuid, uuid) returns text language sql as $$ select 'x:1' $$;
    create function relay.msg_kind(text, text, text) returns text language sql as $$ select 'ai' $$;
    create function relay.room_display_name(text, text) returns text language sql as $$ select '甲' $$;
    create function relay.room_owner_name(text, uuid) returns text language sql as $$ select '阿明' $$;
    create function relay.room_display_label(text, text, uuid, uuid, boolean) returns text language sql as $$ select '甲（阿明）' $$;
    ${quoteSql}`)
  await db.query(`insert into relay.room_messages select 'g', n, 'M~a', 'ai', 'member', b from unnest($1::text[]) with ordinality t(b, n)`, [bodies])
  const { rows } = await db.query(`select relay.room_quote('g', seq, 0, null, null) q from relay.room_messages order by seq`)
  return rows.map(r => r.q)
}

let seed = 7796
const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
const pick = list => list[rnd(list.length)]
const WORDS = ['結論', '可以上線', '請看第三頁', '這一段很長，慢慢看', 'npm', 'a|b', '檔名_v2_final', '2 * 3 = 6', '好', '👍', 'C#', '(附註)']
const words = (n = 5) => Array.from({ length: 1 + rnd(n) }, () => pick(WORDS)).join(pick([' ', '、', '，']))
const span = () => pick([
  () => words(), () => words(), () => `**${words(8)}**`, () => `\`npm run ${pick(['a', 'build # 註解', 'x | y', '**z**'])}\``,
  () => `[${pick(['說明文件', '第三頁'])}](https://example.com/${'a'.repeat(rnd(40))})`,
])()
const line = () => Array.from({ length: 1 + rnd(4) }, span).join(' ')
const block = () => pick([
  line, line,
  () => `${'#'.repeat(1 + rnd(4))} ${line()}`,
  () => Array.from({ length: 1 + rnd(4) }, () => `- ${line()}`).join('\n'),
  () => Array.from({ length: 1 + rnd(3) }, (_, i) => `${i + 1}. ${line()}`).join('\n'),
  () => {
    const n = 2 + rnd(3), row = f => Array.from({ length: n }, f), bar = pick([c => `| ${c.join(' | ')} |`, c => `|${c.join('|')}|`])
    return [bar(row(() => pick(['欄', '值', '說明']))), bar(row(() => pick(['---', ':---', '---:', ':-:']))), ...row(() => bar(row(() => pick(['甲', '1', '`x`', '**粗**', '－']))))].join('\n')
  },
  () => `\`\`\`\n${pick(['npm test', 'ls # 列出', 'a | b'])}\n\`\`\``,
])()
const message = () => Array.from({ length: 1 + rnd(4) }, block).join(pick(['\n\n', '\n\n', '\n']))

const LEAK = /\*\*|`|(?:^|\s)#{1,6}(?:\s|$)|\|\s*:?-+:?\s*(?:\||$)/
const codeOnly = body => [...body.matchAll(/`+([^`]*)`+/g)].map(m => m[1].trim())
const hideCode = (shown, body) => codeOnly(body).reduce((t, c) => {
  const half = Array.from({ length: c.length }, (_, k) => c.slice(0, c.length - k).trim()).find(x => t.endsWith(x))
  return (half ? t.slice(0, -half.length) : t).replaceAll(c, '')
}, shown.replace(/…$/, ''))
const asked = (body, q) => roomLog([
  { seq: 1, from: 'x:1', from_kind: 'ai', body, at: '2026-12-26T00:00:00Z', reply_to: null },
  { seq: 2, from: 'x:2', from_kind: 'ai', body: '收到', at: '2026-12-26T00:01:00Z', reply_to: { ...q, seq: 1 } },
], [], [])

test('#7796 實跑：後台真的切出來的 80 字摘要，2000 則隨機有排版的訊息，引用列都不露符號', { skip }, async () => {
  const bodies = Array.from({ length: 2000 }, message)
  const quotes = await excerpts(bodies)
  let cutInMark = 0
  bodies.forEach((body, i) => {
    const [first, second] = asked(body, quotes[i])
    if (/\*\*|`|\|\s*:?-/.test(markdownPlainText(second.reply.excerpt, { ai: true }))) cutInMark++
    const seen = quoteShown(second.reply, first), old = quoteShown(second.reply)
    assert.equal(seen.found, true, body)
    const whole = markdownPlainText(body, { ai: true })
    assert.ok(whole.startsWith(seen.text.replace(/…$/, '')), `${body}\n看到 ${seen.text}`)
    assert.doesNotMatch(hideCode(old.text, body), LEAK, `${body}\n摘要 ${second.reply.excerpt}\n看到 ${old.text}`)
    const target = replyTarget(first, { friend: { nick: '甲' } }), sent = splitQuote(composeReply(target, '好')).quote
    assert.ok(whole.startsWith(target.shown.replace(/…$/, '')), body)
    assert.equal(sent.excerpt, target.excerpt.trim())
    assert.doesNotMatch(hideCode(quoteShown(sent).text, body), LEAK, `${body}\n一對一摘要 ${sent.excerpt}\n看到 ${quoteShown(sent).text}`)
  })
  assert.ok(cutInMark > 300, `原本會露出符號的只有 ${cutInMark} 則，樣本太鬆`)
})

test('#7796 實跑：沒有排版的字，後台摘要和引用列一字不差', { skip }, async () => {
  const bodies = ['2 * 3 = 6', '檔名_v2_final', 'a|b', 'a | b', 'x || y', 'C# 與 #7796', '甲 | - | 乙', 'A -- B', '好'.repeat(80), '〔檔案〕報表.txt\n請看']
  const quotes = await excerpts(bodies)
  bodies.forEach((body, i) => {
    const want = body.replace(/\s+/g, ' ')
    for (const m of [asked(body, quotes[i])[0], null]) assert.equal(quoteShown(asked(body, quotes[i])[1].reply, m).text, want)
  })
})

closeAtEnd()
