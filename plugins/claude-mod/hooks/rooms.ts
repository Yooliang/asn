import { buildSendArgv, frameOf, isPairRoom, type SendConfig, type SendInput } from './lib.ts'
import type { Reply } from './replied.ts'

const KEPT = 200
const NOT_SENT = 3
const OLD_MARK = '不認得的參數 --pair'

export type Ran = { exitCode: number; stdout: string; stderr?: string }

export const PAIR_OLD_TEXT = '這台的 asn-cli 太舊，還不能用一對一房間編號寄，這封沒有寄出。先改用 to 寄（reply_to 要給信件編號，不能給房間序號）；更新 ASN 之後就能用房間編號'

const said = (r: Ran): string => (r.stderr || r.stdout).trim()
export const pairTooOld = (r: Ran): boolean => r.exitCode !== 0 && `${r.stderr ?? ''}${r.stdout}`.includes(OLD_MARK)

type Seen = { room: string; seq: number; from: string; answered: boolean }

export function createRooms() {
  const seen = new Map<string, Seen>()
  return {
    note(text: string) {
      const letter = frameOf(text)
      if (!letter?.id || !isPairRoom(letter.pairRoom) || seen.has(letter.id)) return
      seen.set(letter.id, { room: letter.pairRoom, seq: letter.pairSeq, from: letter.address, answered: false })
      for (const id of [...seen.keys()].slice(0, -KEPT)) seen.delete(id)
    },
    of(id: string | undefined, to: string | undefined): string | undefined {
      const letter = id ? seen.get(id.toLowerCase()) : undefined
      return letter && letter.from === to?.trim() ? letter.room : undefined
    },
    who: (room: string): string | undefined => [...seen.values()].findLast(l => l.room === room.trim())?.from,
    asked(room: string, ref: string): string {
      const seq = Number(ref.replace(/^#/, ''))
      return [...seen].find(([, l]) => l.room === room.trim() && l.seq > 0 && l.seq === seq)?.[0] ?? ref.toLowerCase()
    },
    sent(room: string) {
      for (const l of seen.values()) if (l.room === room.trim()) l.answered = true
    },
    withSent: (answers: Map<string, Reply>): Map<string, Reply> => new Map([...answers].map(([id, a]) => [id, seen.get(id)?.answered ? 'replied' : a])),
  }
}

export type Rooms = ReturnType<typeof createRooms>

export async function runLetter(input: SendInput, room: string | undefined, c: SendConfig, run: (argv: string[]) => Promise<Ran>, log: (text: string) => void): Promise<{ error: string } | Ran> {
  if (room) {
    const built = buildSendArgv({ ...input, to: undefined, room }, c)
    const r = 'argv' in built ? await run(built.argv) : undefined
    if (r && r.exitCode !== NOT_SENT && !pairTooOld(r)) return r
    if (r) log(`asn 沒寄進房間，改寄回信位址：${said(r).split('\n')[0]}`)
  }
  const built = buildSendArgv(input, c)
  return 'error' in built ? built : run(built.argv)
}
