import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ledgerMailbox } from './ledger-book.mjs'
import { Ledger } from './ledger-files.mjs'
import { cleanAttachments, ensureDir, extrasOf, recordOf, roomSender, UUID_RE } from './lib.mjs'

export const FULL_LIST = 20
const POLL = fileURLToPath(new URL('./poll.py', import.meta.url))
const sleep = ms => new Promise(r => setTimeout(r, ms))
export const askDir = ledger => path.join(ledger.root, 'ask')
export const windowOf = label => (label?.includes('~') ? label.slice(label.indexOf('~') + 1) : '')

function groupMail({ room, member, seq, label, msg, own }) {
  const attachments = cleanAttachments(msg.attachments)
  return {
    id: `room:${room}:${seq}:${label ?? member}`, room, seq, trust: msg.trust ?? null, from_node: msg.from, from_agent: roomSender(msg),
    to_agent: windowOf(label) || null, reply_to: null, created_at: msg.at ?? null, expects_reply: null, body: msg.body,
    ...extrasOf({ ...msg, ...own }),
    ...(attachments.length ? { attachments } : {}),
  }
}

function pairMail({ room, member, seq, label, msg, own }) {
  const { from_node, from_name: from_agent, trust } = msg
  const { received_at, ...mail } = recordOf({
    ...extrasOf({ ...msg, ...own }), from_node, from_agent, trust, to_agent: label, ...own.letter,
    id: UUID_RE.test(msg.legacy_id ?? '') ? msg.legacy_id : `room:${room}:${seq}:${member}`,
    body: msg.body, created_at: msg.at, expects_reply: msg.expects_reply, attachments: msg.attachments,
  })
  return mail
}

export const mailOf = letter => (letter.kind === 'pair' ? pairMail(letter) : groupMail(letter))

export function localMails({ ledger = new Ledger(), all = false, now = Date.now() } = {}) {
  if (!ledger.used()) return null
  const got = ledgerMailbox(ledger, now, { all })
  if (got.error) throw new Error(`本機帳本讀不到（${got.error}）`)
  const mails = got.letters.map(letter => ({ ...mailOf(letter), at: { room: letter.room, member: letter.member, seq: letter.seq, by: letter.by }, phase: letter.phase }))
  return { ledger, mails, broken: got.broken }
}

function askPoll(request) {
  if (!fs.existsSync(POLL)) return { error: 'no_writer' }
  const got = spawnSync('python3', [POLL, 'ledger'], { input: JSON.stringify(request), encoding: 'utf8' })
  try { return JSON.parse(got.stdout) } catch { return { error: 'no_writer' } }
}

export async function askWriter(ledger, request, waitMs = 10_000) {
  if (!ledger.writer()) return askPoll(request)
  const dir = askDir(ledger)
  ensureDir(dir)
  const base = path.join(dir, crypto.randomUUID())
  fs.writeFileSync(`${base}.tmp`, JSON.stringify(request), { mode: 0o600 })
  fs.renameSync(`${base}.tmp`, `${base}.json`)
  for (const until = Date.now() + waitMs; Date.now() < until; await sleep(30)) {
    let text = null
    try { text = fs.readFileSync(`${base}.answer`, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw e }
    if (text !== null) { fs.rmSync(`${base}.answer`, { force: true }); return JSON.parse(text) }
  }
  try { fs.unlinkSync(`${base}.json`); return { error: 'no_writer' } } catch { return { error: 'no_answer' } }
}

export const ASK_TROUBLE = {
  no_writer: '收信程式沒有在跑，先不能記：跑 bash start.sh 叫起來再試一次',
  no_answer: '收信程式收到了，但還沒回覆結果；等一下用 node inbox.mjs 看這封現在的狀態',
  taken: '別人正在處理', wait: '剛才沒做成，還沒到可以再試的時間', spent: '已經試了四次都沒做完，不再交出來', no_message: '找不到這封信', not_holder: '這封信現在不在你手上，先認領再標', not_member: '已經不在這個對話裡',
}
export const troubleOf = code => ASK_TROUBLE[code] ?? `本機帳本記不進去（${code}）`

export async function noteReplied(id) {
  const book = localMails({ all: true })
  const at = book?.mails.find(m => m.id === id)?.at
  if (!at) return null
  const got = await askWriter(book.ledger, { op: 'mark', room: at.room, member: at.member, mark: { step: 'done', replied: true, seqs: [at.seq] } })
  return got.ok ? null : `信寄出了，但這封來信還沒標成已處理：${troubleOf(got.error)}。之後跑 node inbox.mjs --done ${id}`
}
