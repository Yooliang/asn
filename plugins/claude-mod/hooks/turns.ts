import { carriesFrame } from './frame.ts'
import { asnBlocks, replyBody, type AsnBlock } from './lib.ts'

export type Mail = { from: string; id: string }
export type Target = { to?: string; replyTo?: string }
export type Item = Mail & { replied: boolean; answered: boolean; reminded: boolean }
export type Entry = { probe: string; mail?: Mail; replied: boolean; answered: boolean; toolAfter: boolean; arrived: boolean }
export type Closed = { here: Item[]; mixed: boolean }
export type Notice = Mail & { count: number }
export type Outcome = { auto?: Item; notices: Notice[]; remind: Mail[] }

export const REMIND_MARK = '〔ASN 回信提醒〕'
export const FAILED_MARK = '〔ASN 區段未寄出〕'
const isReminder = (text: string): boolean => text.includes(REMIND_MARK) || text.includes(`${FAILED_MARK}下面的 asn 區段`)
export const MISSED_BODY = '這封信是在忙別的工作時插進來的，AI 沒有逐封回覆。需要回覆請再問一次，或到那個視窗查看。'

const RELAY_MARK = '[RELAY 來信]'
const KEPT = 20
const SHORT_TYPED = 8

const squash = (text: string): string => text.replace(/<\/?pasted_content[^>]*>/g, '').replace(/\s+/g, '').toLowerCase()
const list = (mails: readonly Mail[]): string => mails.map(m => `- to=${m.from} reply_to=${m.id}`).join('\n')

export const isOwner = (from: string): boolean => from.startsWith('u:')

const oncePerSender = (mails: readonly Item[]): Notice[] =>
  [...new Map(mails.map(m => [m.from, m])).values()].map(({ from, id }) => ({ from, id, count: new Set(mails.filter(m => m.from === from).map(m => m.id)).size }))

export const noticeBody = (body: string, count: number): string =>
  count > 1 ? body.replace(/^這封信/, `你傳來的 ${count} 封信`) : body

export const ownerNote = (mail?: Mail): string =>
  `〔ASN〕這句是擁有者從 ASN（手機）傳來的，他看不到終端。要給他的回覆用 \`\`\`asn${mail ? ` ${mail.id}` : ''} 區段包起來，包住的部分才會寄到他手機；沒包的不寄。`

const OWNER_LINE = '本人（u: 開頭）的信：回覆只用一種方式，擇一，兩種都用他會收到兩次：用 ```asn <編號> 區段包起來（編號就是上面的 reply_to），包住的部分才會寄到他手機。'
const ownerLine = (mails: readonly Mail[]): string => (mails.some(m => isOwner(m.from)) ? `\n${OWNER_LINE}` : '')
const PARTNER_WAY = '夥伴的信整段回答不會自動寄出，請逐封用 asn_send 回（帶 reply_to），'

export const remindText = (mails: readonly Mail[]): string =>
  mails.every(m => isOwner(m.from))
    ? `${REMIND_MARK}下面本人的信還沒回覆，沒用區段包起來的字不會寄出。每封只寫那一封的回覆：\n${list(mails)}\n${OWNER_LINE}`
    : `${REMIND_MARK}下面的信還沒回覆。它們是在忙碌時併進同一輪的。${PARTNER_WAY}每封只寫那一封的回覆：\n${list(mails)}${ownerLine(mails)}`

export const mergedNote = (mails: readonly Mail[]): string =>
  mails.every(m => isOwner(m.from))
    ? `〔ASN〕這一輪插進了新訊息。下面本人的信每封只寫那一封的回覆：\n${list(mails)}\n${OWNER_LINE}`
    : `〔ASN〕這一輪插進了新訊息。${PARTNER_WAY}每封只寫那一封的回覆：\n${list(mails)}${ownerLine(mails)}`

export function createTurns() {
  let turnId: string | undefined
  let items: Item[] = []
  let mixed = false
  let waiting: Entry[] = []
  let owed: Item[] = []
  let closing: Item[] = []
  let phoned: { probe: string; mail?: Mail }[] = []
  let landed: (Mail | undefined)[] = []

  const whole = (e: Entry, flat: string) => (e.probe.length >= SHORT_TYPED ? flat.includes(e.probe) : flat === e.probe)

  const pick = (matched: Entry[], flat: string): Entry[] => {
    const exact = matched.filter(e => flat === e.probe)
    return exact.length > 1 ? [...matched.filter(e => flat !== e.probe), exact[0] as Entry] : matched
  }

  const add = (mail: Mail, by?: { replied: boolean; answered: boolean }) => {
    if (!items.some(i => i.id === mail.id)) items.push({ from: mail.from, id: mail.id, replied: by?.replied === true, answered: by?.answered === true, reminded: false })
  }
  const disown = (id: string) => {
    owed = owed.filter(i => i.id !== id)
  }
  const merge = (entry: Entry) => {
    waiting = waiting.filter(e => e !== entry)
    mixed = true
    if (entry.mail) add(entry.mail, entry)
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
      const entry: Entry = { probe, replied: false, answered: false, toolAfter: false, arrived: false, ...(mail ? { mail: { from: mail.from, id: mail.id } } : {}) }
      waiting = [...waiting, entry].slice(-KEPT)
      return entry
    },

    expect(text: string, mail: Mail): Entry | undefined {
      const probe = squash(text)
      if (!probe) return undefined
      const already = waiting.find(e => e.mail?.id === mail.id)
      if (already) return already
      const entry: Entry = { probe, mail: { from: mail.from, id: mail.id }, replied: false, answered: false, toolAfter: false, arrived: false }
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
      const reminding = isReminder(text)
      if (reminding) takeReminded()
      const flat = squash(text)
      const hits = pick(waiting.filter(e => e.arrived || whole(e, flat)), flat)
      waiting = waiting.filter(e => !hits.includes(e))
      for (const e of waiting) e.toolAfter = false
      if (mail) add(mail)
      for (const e of hits) if (e.mail) add(e.mail, e)
      const beside = landed
      landed = []
      for (const m of beside) if (m) add(m)
      for (const i of items) disown(i.id)
      const own = hits.some(e => e.mail && flat === e.probe)
      if (items.length > 1 || (items.length > 0 && beside.includes(undefined)) || (items.length > 0 && ((!mail && !own) || hits.some(e => !e.mail)))) mixed = true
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
      if (queued && isReminder(text)) {
        takeReminded()
        return undefined
      }
      const lines = text.split('\n').map(squash)
      const hits = pick(waiting.filter(e => (!queued ? whole(e, flat) : e.probe.length >= SHORT_TYPED ? flat.includes(e.probe) : lines.includes(e.probe))), flat)
      const relayed = queued && (text.includes(RELAY_MARK) || carriesFrame(text))
      if (hits.length === 0 && (!relayed || items.some(i => i.id === delivered?.id))) return undefined
      hits.forEach(merge)
      if (relayed) mixed = true
      if (relayed && delivered) {
        disown(delivered.id)
        add(delivered)
      }
      const open = items.filter(i => !i.replied)
      return open.length > 0 ? mergedNote(open) : undefined
    },

    opening(mail: Mail | undefined): string | undefined {
      if (mail && items.some(i => i.id === mail.id)) return undefined
      landed = [...landed, mail].slice(-KEPT)
      const open = landed.filter(m => m !== undefined)
      return landed.length > 1 && open.length > 0 ? mergedNote(open) : undefined
    },

    phone(text: string, mail: Mail | undefined): () => void {
      const probe = squash(text)
      if (!probe) return () => {}
      const entry = { probe, ...(mail ? { mail: { from: mail.from, id: mail.id } } : {}) }
      phoned = [...phoned, entry].slice(-KEPT)
      return () => {
        phoned = phoned.filter(e => e !== entry)
      }
    },

    takePhone(text: string): { mail?: Mail } | undefined {
      const flat = squash(text)
      const lines = text.split('\n').map(squash)
      const found = phoned.find(e => flat === e.probe) ?? phoned.find(e => (e.probe.length >= SHORT_TYPED ? flat.includes(e.probe) : lines.includes(e.probe)))
      if (found) phoned = phoned.filter(e => e !== found)
      return found
    },

    where(id: string): 'waiting' | 'here' | 'gone' {
      if ([...items, ...closing, ...owed].some(i => i.id === id)) return 'here'
      return waiting.some(e => e.mail?.id === id) ? 'waiting' : 'gone'
    },

    find(id: string): Mail | undefined {
      return [...items, ...owed].find(i => i.id === id) ?? waiting.find(e => e.mail?.id === id)?.mail
    },

    lastOwner(): Mail | undefined {
      const merged = waiting.filter(e => e.toolAfter && e.mail).map(e => e.mail as Mail)
      return [...items, ...merged].filter(m => isOwner(m.from)).pop()
    },

    replied(target: Target, main = true) {
      const to = (target.to ?? '').trim()
      const rid = (target.replyTo ?? '').trim().toLowerCase()
      const queued = waiting.find(e => e.mail && e.mail.id === rid)
      if (queued) queued.replied = queued.answered = true
      const open = [...items, ...owed].filter(i => !i.replied)
      const hits = open.filter(i => i.id === rid)
      for (const hit of [...items, ...owed].filter(i => i.id === rid)) hit.replied = hit.answered = true
      if (hits.length === 0 && !queued && to) {
        const same = open.filter(i => i.from === to)
        if (!rid || same.length === 1) {
          const hit = same[0]
          if (hit) hit.replied = hit.answered = true
        }
      }
      if (!main || !to) return
      const known = [...items, ...owed]
      const pointed = known.find(i => i.id === rid)?.from ?? queued?.mail?.from
      if (rid && pointed !== to) return
      for (const item of known) if (item.from === to) item.replied = true
      for (const e of waiting) if (e.toolAfter && e.mail?.from === to) e.replied = true
    },

    close(id: string): Closed | undefined {
      if (id !== turnId) return undefined
      for (const e of waiting.filter(w => w.toolAfter)) merge(e)
      const closed = { here: items, mixed }
      closing = items
      turnId = undefined
      items = []
      mixed = false
      return closed.here.length > 0 || owed.length > 0 ? closed : undefined
    },

    settle(closed: Closed, reason: string, background: boolean): Outcome {
      const { here } = closed
      closing = []
      const first = closed.mixed ? undefined : here[0]
      const auto = first && !isOwner(first.from) ? first : undefined
      if (closed.mixed) owed.push(...here)
      else if (first && !auto) owed.push(first)
      owed = owed.filter(i => !i.replied)
      let notices: Item[] = []
      let remind: Item[] = []
      if (reason !== 'answer') {
        notices = owed.filter(i => here.includes(i))
      } else {
        const due = owed.filter(i => !background || isOwner(i.from))
        notices = due.filter(i => i.reminded && here.includes(i))
        remind = due.filter(i => !i.reminded)
        for (const i of remind) i.reminded = true
      }
      owed = owed.filter(i => !notices.includes(i))
      return { ...(auto ? { auto } : {}), notices: oncePerSender(notices), remind }
    },

    giveUp(mails: readonly Mail[]): Notice[] {
      const gone = owed.filter(i => mails.some(m => m.id === i.id))
      owed = owed.filter(i => !gone.includes(i))
      return oncePerSender(gone.filter(i => !i.replied))
    },
  }
}

const SENT_ROWS_KEY = 'asn:sent-rows'
const OWNER_KEY = 'asn:owner'
const ROWS_KEPT = 500
const SIDS_KEPT = 50

export type SegmentOutcome = { id?: string; ok: boolean; detail: string }
export type Unsent = { id: string; to: string; body: string; text: string }

export type OutboxIo = {
  send: (input: { to: string; body: string; expects_reply: boolean; reply_to?: string }) => Promise<string | undefined>
  sid: () => Promise<string>
  load: (key: string) => Promise<unknown>
  save: (key: string, value: unknown) => Promise<unknown>
  log: (text: string) => void
  report?: (outcome: SegmentOutcome) => void
}

export const failedText = (failures: readonly string[]): string =>
  `${FAILED_MARK}下面的 asn 區段未確認寄出（可能已送到本人，也可能沒有）。先看每項的說明：說明寫可能已送到的不要重寄，確定沒寄出的才改用 asn_send 寄：\n${failures.map(f => `- ${f}`).join('\n')}`

export function createOutbox(turns: ReturnType<typeof createTurns>) {
  let active: string | undefined
  let quiet = false
  let owner: string | undefined
  let chain: Promise<unknown> = Promise.resolve()
  let dangling: AsnBlock[] = []
  let failures: Unsent[] = []
  let sent = new Map<string, Set<string>>()
  const rows = new Set<string>()

  const flatten = (body: string) => body.replace(/\s+/g, '')
  const keyOf = (to: string, body: string) => `${to}\n${flatten(body)}`
  const duplicate = (to: string, body: string, replyTo: string): boolean => {
    const ids = sent.get(keyOf(to, body))
    return !!ids && (!replyTo || ids.has('') || ids.has(replyTo))
  }
  const claim = (to: string, body: string, replyTo: string) => {
    const key = keyOf(to, body)
    sent.set(key, (sent.get(key) ?? new Set()).add(replyTo))
  }
  const arrived = (to: string, body: string, replyTo: string) => {
    const covers = (f: Unsent) => f.body === flatten(body) && (!f.to || f.to === to) && (!f.id || !replyTo || f.id === replyTo)
    failures = failures.filter(f => !covers(f))
  }
  const missed = (to: string, body: string, id: string, text: string) => {
    if (!failures.some(f => f.text === text && f.body === flatten(body))) failures.push({ id, to, body: flatten(body), text })
  }
  const unclaim = (to: string, body: string, replyTo: string) => {
    const ids = sent.get(keyOf(to, body))
    ids?.delete(replyTo)
    if (ids && ids.size === 0) sent.delete(keyOf(to, body))
  }
  const note = (io: OutboxIo, what: string, err: unknown) => io.log(`asn ${what}失敗：${err instanceof Error ? err.message : String(err)}`)

  const firstTime = async (io: OutboxIo, uuid: string): Promise<boolean> => {
    if (rows.has(uuid)) return false
    rows.add(uuid)
    try {
      const stored = await io.load(SENT_ROWS_KEY)
      const list = Array.isArray(stored) ? (stored as string[]) : []
      if (list.includes(uuid)) return false
      await io.save(SENT_ROWS_KEY, [...list, uuid].slice(-ROWS_KEPT))
    } catch (err) {
      note(io, '記下已寄區段', err)
    }
    return true
  }

  const owners = async (io: OutboxIo): Promise<Record<string, string>> => {
    const stored = await io.load(OWNER_KEY)
    return stored && typeof stored === 'object' ? (stored as Record<string, string>) : {}
  }

  const lastAddress = async (io: OutboxIo): Promise<string | undefined> => {
    if (owner) return owner
    try {
      return (await owners(io))[await io.sid()]
    } catch (err) {
      note(io, '讀本人位址', err)
      return undefined
    }
  }

  const deliver = async (io: OutboxIo, block: AsnBlock) => {
    const known = block.id ? turns.find(block.id) : turns.lastOwner()
    const replyTo = block.id ?? known?.id ?? ''
    const report = (ok: boolean, detail: string) => io.report?.({ ...(replyTo ? { id: replyTo } : {}), ok, detail })
    if (known && !isOwner(known.from)) {
      io.log('asn 區段只寄給本人；夥伴的信請用 asn_send')
      report(false, '區段沒寄出：編號是夥伴的信，區段只寄給本人')
      return
    }
    const to = known?.from ?? (await lastAddress(io))
    const said = `「${[...block.body].slice(0, 30).join('')}」`
    const what = `${replyTo ? `回 ${replyTo}` : '新信'}${said}`
    if (!to) {
      io.log(`asn 區段沒寄出（${what}）：這個視窗還不知道本人的收件位址`)
      missed('', block.body, replyTo, `${what}：這個視窗還不知道本人的收件位址`)
      report(false, '區段沒寄出：這個視窗還不知道本人的收件位址')
      return
    }
    const target = { to, ...(replyTo ? { replyTo } : {}) }
    if (duplicate(to, block.body, replyTo)) {
      turns.replied(target)
      report(true, '區段已寄出')
      return
    }
    claim(to, block.body, replyTo)
    const why = await io
      .send({ to, ...replyBody(block.body), ...(replyTo ? { reply_to: replyTo } : {}) })
      .catch(err => (err instanceof Error ? err.message : String(err)))
    if (why === undefined) {
      arrived(to, block.body, replyTo)
      turns.replied(target)
      report(true, '區段已寄出')
      return
    }
    unclaim(to, block.body, replyTo)
    io.log(`asn 區段沒寄出（${what}）：${why}`)
    missed(to, block.body, replyTo, `${replyTo ? `to=${to} reply_to=${replyTo}${said}` : what}：${why}`)
    report(false, `區段沒寄出：${why}`)
  }

  const queue = (io: OutboxIo, job: () => Promise<unknown>): Promise<unknown> => {
    chain = chain.then(job).catch(err => note(io, '寄 asn 區段', err))
    return chain
  }

  return {
    begin(turnId: string, text: string) {
      active = turnId
      quiet = text.includes(FAILED_MARK)
      dangling = []
      failures = []
      sent = new Map()
    },

    row(io: OutboxIo, uuid: string, text: string): Promise<unknown> {
      if (active === undefined) return chain
      const blocks = asnBlocks(text)
      if (blocks.length === 0) return chain
      return queue(io, async () => {
        if (!(await firstTime(io, uuid))) return
        for (const block of blocks) {
          if (block.closed) await deliver(io, block)
          else dangling.push(block)
        }
      })
    },

    async end(io: OutboxIo, turnId: string): Promise<Unsent[]> {
      if (active !== turnId) return []
      active = undefined
      await queue(io, async () => {
        const rest = dangling
        dangling = []
        for (const block of rest) await deliver(io, block)
      })
      const out = quiet ? [] : failures
      failures = []
      return out
    },

    busy: (turnId: string): boolean => active === turnId,

    async remember(io: OutboxIo, from: string | undefined) {
      if (!from || !isOwner(from) || from === owner) return
      owner = from
      try {
        const map = await owners(io)
        const sid = await io.sid()
        delete map[sid]
        await io.save(OWNER_KEY, Object.fromEntries([...Object.entries(map), [sid, from]].slice(-SIDS_KEPT)))
      } catch (err) {
        note(io, '記下本人位址', err)
      }
    },

    async tool(to: string, body: string, replyTo: string, run: () => Promise<boolean>): Promise<'sent' | 'duplicate' | 'failed'> {
      await chain
      if (!isOwner(to)) return (await run()) ? 'sent' : 'failed'
      if (duplicate(to, body, replyTo)) return 'duplicate'
      claim(to, body, replyTo)
      const ok = await run().catch(err => {
        unclaim(to, body, replyTo)
        throw err
      })
      if (ok) arrived(to, body, replyTo)
      else unclaim(to, body, replyTo)
      return ok ? 'sent' : 'failed'
    },
  }
}
