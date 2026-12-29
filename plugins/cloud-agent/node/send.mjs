import fs from 'node:fs'
import path from 'node:path'
import { cfg, Fail, need, postOnce, realName, TO_RE, UUID_RE } from './lib.mjs'

const MAX_BODY = 20000
const USAGE = '用法：node send.mjs --to <節點>[/<視窗>]|u:<帳號代號> --body "<內文>"|- (--reply | --no-reply) [--reply-to <編號>] [--from <名字>]'

function quotaNote(r) {
  if (r?.recipient_quota?.state !== 'exhausted') return null
  const base = '提醒：這封信已寄出，但對方額度可能不夠、已經停止回應。'
  const at = Date.parse(r.recipient_quota.resets_at)
  if (Number.isNaN(at)) return base
  const t = new Date(at + 8 * 3600 * 1000), p = n => String(n).padStart(2, '0')
  return `${base}預計台北時間 ${t.getUTCFullYear()}/${t.getUTCMonth() + 1}/${t.getUTCDate()} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())} 重置。`
}

async function main(argv) {
  const a = {}
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => { if (i + 1 >= argv.length) throw new Fail(1, `${k} 缺少參數\n${USAGE}`); return argv[++i] }
    if (k === '--to') a.to = v(); else if (k === '--body') a.body = v(); else if (k === '--body-file') a.bodyFile = v()
    else if (k === '--reply-to') a.replyTo = v(); else if (k === '--from') a.from = v()
    else if (k === '--reply') a.reply = true; else if (k === '--no-reply') a.noReply = true
    else throw new Fail(1, `不認得的參數 ${k}\n${USAGE}`)
  }
  if (!a.to) throw new Fail(1, `缺少 --to\n${USAGE}`)
  if (a.reply && a.noReply) throw new Fail(1, '--reply 與 --no-reply 不能同時給')
  if (!a.reply && !a.noReply) throw new Fail(1, '請說明要不要回信：等對方回就加 --reply，只是告知就加 --no-reply')
  let body = a.bodyFile ? fs.readFileSync(a.bodyFile, 'utf8') : a.body === '-' ? fs.readFileSync(0, 'utf8') : a.body
  body = (body ?? '').replace(/\s+$/, '')
  if (!body) throw new Fail(1, '內文是空的')
  if (body.length > MAX_BODY) throw new Fail(1, `內文 ${body.length} 字，超過 ${MAX_BODY} 字`)
  if (a.replyTo && !UUID_RE.test(a.replyTo)) throw new Fail(1, '--reply-to 要是信件編號（uuid）')
  const slash = a.to.indexOf('/')
  const toNode = slash < 0 ? a.to : a.to.slice(0, slash), shown = slash < 0 ? '' : a.to.slice(slash + 1)
  if (!TO_RE.test(toNode)) throw new Fail(1, `--to ${a.to} 的節點代號或帳號位址格式不對`)
  need()
  if (toNode === cfg.node) throw new Fail(1, '收件人是自己這個節點')
  const from = (a.from || cfg.names[0]).trim().slice(0, 100)
  if (!cfg.names.includes(from)) throw new Fail(1, `「${from}」不在自己的名字清單上（${cfg.names.join('、')}）`)
  const used = a.replyTo && fs.existsSync(path.join(cfg.home, 'ledger', 'rooms'))
  const kept = used ? await import('./ledger-local.mjs').then(m => m.localMails({ all: true })?.mails).catch(() => []) : []
  const toAgent = realName(a.replyTo, toNode, shown, kept)
  let r
  try {
    r = await postOnce('send', { to_node: toNode, to_agent: toAgent || undefined, body, reply_to: a.replyTo || undefined, from_agent: from, expects_reply: !!a.reply }, x => typeof x.id === 'string')
  } catch (e) {
    if (e.unsure) throw new Fail(4, `不確定這封信有沒有寄出，先問對方有沒有收到再重寄（${e.message}）`)
    throw new Fail(4, `send 失敗：${e.message}${e.status === 429 ? '（太快了，每分鐘最多 30 封，等一分鐘再寄）' : ''}${e.paused ? '；這封沒有寄出，恢復後要再寄一次' : ''}`)
  }
  console.log(`sent id=${r.id} to=${a.to} from=${cfg.node}/${from}`)
  const note = quotaNote(r)
  if (note) console.log(note)
  if (!used) return
  const left = await import('./ledger-local.mjs').then(m => m.noteReplied(a.replyTo.toLowerCase())).catch(e => `信寄出了，但本機帳本記不到（${e.message}）`)
  if (left) console.error(left)
}

main(process.argv.slice(2)).then(() => {}, e => { console.error(e instanceof Fail ? e.message : `錯誤：${e.message}`); process.exitCode = e instanceof Fail ? e.code : 4 })
