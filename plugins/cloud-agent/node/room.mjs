import fs from 'node:fs'
import { api, attachedBody, EXIT_ATTACH_MISSING, Fail, need, externalBlock, prepareFiles, uploadFiles } from './lib.mjs'

async function missingOnPost(room, seq, as, items, ids) {
  const unsure = why => new Fail(EXIT_ATTACH_MISSING, `訊息已發出，但讀不回來、不確定附件有沒有附上（${why}）。不要重發，先用 read 看那一則`)
  const r = await api('room_read', { query: `&room=${encodeURIComponent(room)}${as}&since=${seq - 1}&limit=1` }).catch(e => { throw unsure(e.message) })
  const post = (r?.messages ?? []).find(m => m.seq === seq)
  if (!post) throw unsure(`找不到第 ${seq} 則`)
  const bound = new Set((post.attachments ?? []).map(x => String(x.id).toLowerCase()))
  return items.filter((_, i) => !bound.has(ids[i])).map(i => i.name)
}

async function main(argv) {
  const [cmd, ...rest] = argv
  const a = { files: [] }
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i], v = () => { if (i + 1 >= rest.length) throw new Fail(1, `${k} 缺少參數`); return rest[++i] }
    if (k === '--room') a.room = v(); else if (k === '--as') a.as = v(); else if (k === '--body') a.body = v(); else if (k === '--tail') a.tail = true; else if (k === '--file') a.files.push(v())
    else throw new Fail(1, `不認得的參數 ${k}`)
  }
  if (a.files.length && cmd !== 'post') throw new Fail(1, '--file 只有發言（post）能用')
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
    const text = ((a.body === '-' ? fs.readFileSync(0, 'utf8') : a.body) ?? '').replace(/\s+$/, '')
    const items = prepareFiles(a.files), body = attachedBody(items, text)
    if (!body || body.length > 20000) throw new Fail(1, '內文空白或超過 20000 字')
    const ids = await uploadFiles(items)
    const r = await api('room_post', { method: 'POST', body: { room: a.room, body, ...(a.as ? { as_agent: a.as } : {}), ...(ids.length ? { attachment_ids: ids } : {}) } })
    console.log(`posted seq=${r.seq} mentions=${(r.mentions ?? []).join(',')}`)
    const lack = ids.length ? await missingOnPost(a.room, r.seq, as, items, ids) : []
    if (lack.length) throw new Fail(EXIT_ATTACH_MISSING, `訊息已發出，但 ${lack.join('、')} 沒附上。不要重發整則，另外再發一次沒附上的檔`)
  } else throw new Fail(1, '用法：node room.mjs list | read --room X [--as 名字] | post --room X --body "…" [--as 名字] [--file <路徑>]…')
}
main(process.argv.slice(2)).then(() => {}, e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}`); process.exitCode = e instanceof Fail ? e.code : 4 })
