import fs from 'node:fs'
import { api, cfg, Fail, need, externalBlock, postOnce } from './lib.mjs'

async function main(argv) {
  const [cmd, ...rest] = argv
  const a = {}
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i], v = () => { if (i + 1 >= rest.length) throw new Fail(1, `${k} 缺少參數`); return rest[++i] }
    if (k === '--room') a.room = v(); else if (k === '--as') a.as = v(); else if (k === '--body') a.body = v(); else if (k === '--tail') a.tail = true
    else throw new Fail(1, `不認得的參數 ${k}`)
  }
  need()
  const as = a.as ? `&as_agent=${encodeURIComponent(a.as)}` : ''
  if (cmd === 'list') {
    const r = await api('room_list')
    for (const x of r.rooms ?? []) console.log(`${x.id}\t${x.name}\t未讀=${(x.mine ?? []).map(m => `${m.member}:${m.unread}`).join(',')}\t最後=${x.last_at ?? ''}`)
  } else if (cmd === 'read') {
    if (!a.room) throw new Fail(1, '缺少 --room')
    const r = await api('room_read', { query: `&room=${encodeURIComponent(a.room)}${as}${a.tail ? '&limit=20' : ''}` })
    for (const m of r.messages ?? []) console.log(`#${m.seq} for_me=${m.for_me}\n${externalBlock({ ...m, room: a.room, from_node: m.from, from_agent: m.from_name })}\n`)
  } else if (cmd === 'post') {
    if (!a.room) throw new Fail(1, '缺少 --room')
    const body = ((a.body === '-' ? fs.readFileSync(0, 'utf8') : a.body) ?? '').replace(/\s+$/, '')
    if (!body || body.length > 20000) throw new Fail(1, '內文空白或超過 20000 字')
    const r = await postOnce('room_post', { room: a.room, body, ...(a.as ? { as_agent: a.as } : {}) }, x => Number.isInteger(x.seq))
      .catch(e => { throw e.unsure ? new Fail(4, `不確定這則有沒有貼出去，先問群組裡的人有沒有看到再重貼（${e.message}）`) : e })
    console.log(`posted seq=${r.seq} mentions=${(r.mentions ?? []).join(',')}`)
    if (r.unmatched?.length) console.log(`提醒：這則已貼出，但沒有點到 ${r.unmatched.map(n => `@${n}`).join('、')}，群組裡沒有這個名字。`)
  } else throw new Fail(1, '用法：node room.mjs list | read --room X [--as 名字] | post --room X --body "…" [--as 名字]')
}
main(process.argv.slice(2)).then(() => {}, e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}`); process.exitCode = e instanceof Fail ? e.code : 4 })
