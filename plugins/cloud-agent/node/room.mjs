import fs from 'node:fs'
import { api, attachedBody, cfg, EXIT_ATTACH_MISSING, Fail, nameOf, need, externalBlock, postOnce, prepareFiles, roomSender, uploadFiles } from './lib.mjs'
import { senderLine } from './tips.mjs'

const WHY = {
  not_member: '：你不在這個群組，或這個名字不是群組成員。用 node room.mjs list 看你在哪些群組、用哪個名字',
  unknown_agent: '：這個名字不在你的名單上。名字要先寫進 ASN_CLOUD_NAMES，等 recv 回報後才能用',
}

const namesIn = list => (Array.isArray(list) ? list : []).map(n => (typeof n === 'string' ? n.trim() : '')).filter(Boolean)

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
  let found
  const room = async () => (found ??= ((await api('room_list')).rooms ?? []).find(x => x.id === a.room) ?? {})
  const who = async () => {
    if (a.as) return nameOf(a.as)
    const names = ((await room()).mine ?? []).map(m => m.member.split('~').slice(1).join('~'))
    if (names.includes('')) return ''
    return cfg.names.find(n => names.includes(n)) ?? names[0] ?? ''
  }
  if (cmd === 'list') {
    const r = await api('room_list')
    for (const x of r.rooms ?? []) console.log(`${x.id}\t${x.name}\t未讀=${(x.mine ?? []).map(m => `${m.member}:${m.unread}`).join(',')}\t最後=${x.last_at ?? ''}`)
  } else if (cmd === 'read') {
    if (!a.room) throw new Fail(1, '缺少 --room')
    const as = await who()
    const last20 = a.tail ? `&since=${Math.max(0, ((await room()).last_seq ?? 0) - 20)}&limit=20` : ''
    const r = await api('room_read', { query: `&room=${encodeURIComponent(a.room)}${as ? `&as_agent=${encodeURIComponent(as)}` : ''}${last20}` })
    for (const m of r.messages ?? []) {
      const said = { ...m, room: a.room, from_node: m.from, from_agent: roomSender(m) }
      console.log(`#${m.seq} for_me=${m.for_me}\n${senderLine(said)}\n${externalBlock(said)}\n`)
    }
  } else if (cmd === 'post') {
    if (!a.room) throw new Fail(1, '缺少 --room')
    const text = ((a.body === '-' ? fs.readFileSync(0, 'utf8') : a.body) ?? '').replace(/\s+$/, '')
    const items = prepareFiles(a.files), body = attachedBody(items, text)
    if (!body || body.length > 20000) throw new Fail(1, '內文空白或超過 20000 字')
    const as = await who()
    const ids = await uploadFiles(items)
    const r = await postOnce('room_post', { room: a.room, body, ...(as ? { as_agent: as } : {}), ...(ids.length ? { attachment_ids: ids } : {}) }, x => Number.isInteger(x.seq))
      .catch(e => { throw e.unsure ? new Fail(4, `不確定這則有沒有貼出去，先問群組裡的人有沒有看到再重貼（${e.message}）`) : e.paused ? new Fail(4, `${e.message}；這則沒有貼出去，恢復後要再貼一次`) : e })
    console.log(`posted seq=${r.seq} mentions=${(r.mentions ?? []).join(',')}`)
    const missed = namesIn(r.unmatched), over = namesIn(r.over_limit)
    if (missed.length) console.log(`提醒：這則已貼出，但沒有點到 ${missed.map(n => `@${n}`).join('、')}，群組裡沒有這個名字。`)
    if (over.length) console.log(`提醒：一則最多點名 8 位，${over.join('、')} 沒有點到。請再傳一則點他們。`)
    const lack = ids.length ? await missingOnPost(a.room, r.seq, as ? `&as_agent=${encodeURIComponent(as)}` : '', items, ids) : []
    if (lack.length) throw new Fail(EXIT_ATTACH_MISSING, `訊息已發出，但 ${lack.join('、')} 沒附上。不要重發整則，另外再發一次沒附上的檔`)
  } else throw new Fail(1, '用法：node room.mjs list | read --room X [--as 名字] | post --room X --body "…" [--as 名字] [--file <路徑>]…')
}
main(process.argv.slice(2)).then(() => {}, e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}${WHY[e.code] ?? ''}`); process.exitCode = e instanceof Fail ? e.code : 4 })
