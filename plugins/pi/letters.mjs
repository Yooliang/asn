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
  const unsaved = new Map()
  const save = (id, step, ran) => {
    writeJsonAtomic(doneFile(inboxDir, sessionId, id), { v: 1, id, ledger: true, step, ran, pid, at: now() })
    unsaved.delete(id)
  }
  const receipt = (id, step, ran) => {
    try {
      save(id, step, ran)
    } catch (err) {
      unsaved.set(id, { step, ran })
      log(`ASN 記不下信 ${id} 做到哪（${step}），等一下再記：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const close = (id, step) => {
    const ran = open.get(id)?.ran === true
    open.delete(id)
    receipt(id, step, ran)
  }
  return {
    recover() {
      const dir = path.join(inboxDir, sessionId, 'done')
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        const id = path.basename(name, '.json')
        if (!name.endsWith('.json') || !ID_RE.test(id)) continue
        let taken
        try {
          taken = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
        } catch {
          continue
        }
        if (taken?.ledger === true && taken.step === undefined) receipt(id, 'back', false)
      }
    },
    enter(id) {
      open.set(id, { ran: false })
      receipt(id, 'in', false)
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
    settled() {
      for (const [id, letter] of [...open]) if (letter.ran) close(id, 'over')
    },
    retry() {
      for (const [id, { step, ran }] of [...unsaved]) {
        try {
          save(id, step, ran)
        } catch {
          continue
        }
        log(`ASN 補記好信 ${id} 做到哪（${step}）`)
      }
    },
    leave() {
      this.retry()
      for (const [id, letter] of [...open]) close(id, letter.ran ? 'over' : 'back')
    },
  }
}
