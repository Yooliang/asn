import fs from 'node:fs'
import path from 'node:path'
import { validSessionId, writeJsonAtomic } from './inbox.mjs'

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/

const doneFile = (inboxDir, sessionId, id) => path.join(inboxDir, sessionId, 'done', `${id}.json`)

export function claimLetter(inboxDir, sessionId, id) {
  if (!validSessionId(sessionId) || !ID_RE.test(id)) return false
  const target = doneFile(inboxDir, sessionId, id)
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.renameSync(path.join(inboxDir, sessionId, `${id}.json`), target)
    return true
  } catch (err) {
    if (err?.code === 'ENOENT') return false
    throw err
  }
}

export function createLetters({ inboxDir, sessionId, pid, now = Date.now, log = () => {} }) {
  const open = new Map()
  const receipt = (id, step, ran) => {
    try {
      writeJsonAtomic(doneFile(inboxDir, sessionId, id), { v: 1, id, ledger: true, step, ran, pid, at: now() })
    } catch (err) {
      log(`ASN 記不下信 ${id} 做到哪（${step}）：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const close = (id, step) => {
    const ran = open.get(id)?.ran === true
    open.delete(id)
    receipt(id, step, ran)
  }
  return {
    enter(id, busy) {
      open.set(id, { ran: busy, queued: busy })
      receipt(id, 'in', busy)
    },
    refused(id) {
      close(id, 'back')
    },
    started() {
      for (const [id, letter] of open) {
        if (letter.ran) continue
        letter.ran = true
        receipt(id, 'in', true)
      }
    },
    read(id) {
      const letter = open.get(id)
      if (letter) letter.queued = false
    },
    settled() {
      for (const [id, letter] of [...open]) if (letter.ran) close(id, 'over')
    },
    leave() {
      for (const [id, letter] of [...open]) close(id, letter.ran && !letter.queued ? 'over' : 'back')
    },
  }
}
