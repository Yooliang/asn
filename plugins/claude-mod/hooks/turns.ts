export type Mail = { from: string; id: string }
export type Target = { to?: string; replyTo?: string }
export type Item = Mail & { replied: boolean; reminded: boolean }
export type Entry = { probe: string; mail?: Mail; replied: boolean; toolAfter: boolean; arrived: boolean }
export type Closed = { here: Item[]; mixed: boolean }
export type Outcome = { auto?: Item; notices: Mail[]; remind: Mail[] }

export const REMIND_MARK = '〔ASN 回信提醒〕'
export const MISSED_BODY = '這封信是在忙別的工作時插進來的，AI 沒有逐封回覆。需要回覆請再問一次，或到那個視窗查看。'

const RELAY_MARK = '[RELAY 來信]'
const KEPT = 20
const SHORT_TYPED = 8

const squash = (text: string): string => text.replace(/<\/?pasted_content[^>]*>/g, '').replace(/\s+/g, '').toLowerCase()
const list = (mails: readonly Mail[]): string => mails.map(m => `- to=${m.from} reply_to=${m.id}`).join('\n')

export const remindText = (mails: readonly Mail[]): string =>
  `${REMIND_MARK}下面的信還沒回覆。它們是在忙碌時併進同一輪的，整段回答不會自動寄出。請逐封用 asn_send 回（帶 reply_to），每封只寫那一封的回覆：\n${list(mails)}`

export const mergedNote = (mails: readonly Mail[]): string =>
  `〔ASN〕這一輪插進了新訊息，整段回答不會自動寄給任何人。下面的信請逐封用 asn_send 回（帶 reply_to），每封只寫那一封的回覆：\n${list(mails)}`

export function createTurns() {
  let turnId: string | undefined
  let items: Item[] = []
  let mixed = false
  let waiting: Entry[] = []
  let owed: Item[] = []

  const whole = (e: Entry, flat: string) => (e.probe.length >= SHORT_TYPED ? flat.includes(e.probe) : flat === e.probe)

  const pick = (matched: Entry[], flat: string): Entry[] => {
    const exact = matched.filter(e => flat === e.probe)
    return exact.length > 1 ? [...matched.filter(e => flat !== e.probe), exact[0] as Entry] : matched
  }

  const add = (mail: Mail, replied: boolean) => {
    if (!items.some(i => i.id === mail.id)) items.push({ from: mail.from, id: mail.id, replied, reminded: false })
  }
  const disown = (id: string) => {
    owed = owed.filter(i => i.id !== id)
  }
  const merge = (entry: Entry) => {
    waiting = waiting.filter(e => e !== entry)
    mixed = true
    if (entry.mail) add(entry.mail, entry.replied)
  }
  const takeReminded = () => {
    items.push(...owed.filter(i => i.reminded))
    owed = owed.filter(i => !i.reminded)
    mixed = true
  }

  return {
    submit(text: string, running: string | undefined, mail: Mail | undefined): Entry | undefined {
      if (running === undefined) return undefined
      const probe = squash(text)
      if (!probe) return undefined
      const entry: Entry = { probe, replied: false, toolAfter: false, arrived: false, ...(mail ? { mail: { from: mail.from, id: mail.id } } : {}) }
      waiting = [...waiting, entry].slice(-KEPT)
      return entry
    },

    expect(text: string, mail: Mail): Entry | undefined {
      const probe = squash(text)
      if (!probe) return undefined
      const already = waiting.find(e => e.mail?.id === mail.id)
      if (already) return already
      const entry: Entry = { probe, mail: { from: mail.from, id: mail.id }, replied: false, toolAfter: false, arrived: false }
      waiting = [...waiting, entry].slice(-KEPT)
      return entry
    },

    forget(entry: Entry) {
      waiting = waiting.filter(e => e !== entry)
    },

    start(id: string, text: string, mail: Mail | undefined) {
      turnId = id
      items = []
      mixed = false
      const reminding = text.includes(REMIND_MARK)
      if (reminding) takeReminded()
      const flat = squash(text)
      const hits = pick(waiting.filter(e => e.arrived || whole(e, flat)), flat)
      waiting = waiting.filter(e => !hits.includes(e))
      for (const e of waiting) e.toolAfter = false
      if (mail) add(mail, false)
      for (const e of hits) if (e.mail) add(e.mail, e.replied)
      for (const i of items) disown(i.id)
      const own = hits.some(e => e.mail && flat === e.probe)
      if (items.length > 1 || (items.length > 0 && ((!mail && !own) || hits.some(e => !e.mail)))) mixed = true
    },

    toolDone() {
      if (turnId !== undefined) for (const e of waiting) e.toolAfter = true
    },

    appended(text: string, queued = true, delivered?: Mail): string | undefined {
      const flat = squash(text)
      if (turnId === undefined) {
        for (const e of waiting) if (whole(e, flat)) e.arrived = true
        return undefined
      }
      if (queued && text.includes(REMIND_MARK)) {
        takeReminded()
        return undefined
      }
      const lines = text.split('\n').map(squash)
      const hits = pick(waiting.filter(e => (!queued ? whole(e, flat) : e.probe.length >= SHORT_TYPED ? flat.includes(e.probe) : lines.includes(e.probe))), flat)
      const relayed = queued && text.includes(RELAY_MARK)
      if (hits.length === 0 && (!relayed || items.some(i => i.id === delivered?.id))) return undefined
      hits.forEach(merge)
      if (relayed) mixed = true
      if (relayed && delivered) {
        disown(delivered.id)
        add(delivered, false)
      }
      const open = items.filter(i => !i.replied)
      return open.length > 0 ? mergedNote(open) : undefined
    },

    replied(target: Target) {
      const to = (target.to ?? '').trim()
      const rid = (target.replyTo ?? '').trim().toLowerCase()
      const queued = waiting.find(e => e.mail && e.mail.id === rid)
      if (queued) queued.replied = true
      const open = [...items, ...owed].filter(i => !i.replied)
      const hits = open.filter(i => i.id === rid)
      for (const hit of hits) hit.replied = true
      if (hits.length === 0 && !queued && to) {
        const same = open.filter(i => i.from === to)
        if (!rid || same.length === 1) {
          const hit = same[0]
          if (hit) hit.replied = true
        }
      }
    },

    close(id: string): Closed | undefined {
      if (id !== turnId) return undefined
      for (const e of waiting.filter(w => w.toolAfter)) merge(e)
      const closed = { here: items, mixed }
      turnId = undefined
      items = []
      mixed = false
      return closed.here.length > 0 || owed.length > 0 ? closed : undefined
    },

    settle(closed: Closed, reason: string, background: boolean): Outcome {
      const { here } = closed
      const auto = closed.mixed ? undefined : here[0]
      if (closed.mixed) owed.push(...here)
      owed = owed.filter(i => !i.replied)
      let notices: Item[] = []
      let remind: Item[] = []
      if (reason !== 'answer') {
        notices = owed.filter(i => here.includes(i))
      } else if (!background) {
        notices = owed.filter(i => i.reminded && here.includes(i))
        remind = owed.filter(i => !i.reminded)
        for (const i of remind) i.reminded = true
      }
      owed = owed.filter(i => !notices.includes(i))
      return { ...(auto ? { auto } : {}), notices, remind }
    },

    giveUp(mails: readonly Mail[]): Mail[] {
      const gone = owed.filter(i => mails.some(m => m.id === i.id))
      owed = owed.filter(i => !gone.includes(i))
      return gone
    },
  }
}
