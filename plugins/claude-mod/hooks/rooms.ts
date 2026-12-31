import { buildSendArgv, frameOf, isPairRoom, type SendConfig, type SendInput } from './lib.ts'

const KEPT = 200
const NOT_SENT = 3
const OLD_MARK = '不認得的參數 --pair'

export type Ran = { exitCode: number; stdout: string; stderr?: string }

export const PAIR_OLD_TEXT = '這台的 asn-cli 太舊，還不能用一對一房間編號寄，這封沒有寄出。先改用 to 寄；更新 ASN 之後就能用房間編號'

export const pairTooOld = (r: Ran): boolean => r.exitCode !== 0 && `${r.stderr ?? ''}${r.stdout}`.includes(OLD_MARK)

export function createRooms() {
  const seen = new Map<string, { room: string; seq: number; from: string }>()
  return {
    note(text: string) {
      const letter = frameOf(text)
      if (!letter?.id || !isPairRoom(letter.pairRoom)) return
      seen.delete(letter.id)
      seen.set(letter.id, { room: letter.pairRoom, seq: letter.pairSeq, from: letter.address })
      for (const id of [...seen.keys()].slice(0, -KEPT)) seen.delete(id)
    },
    of: (id: string | undefined): string | undefined => (id ? seen.get(id.toLowerCase())?.room : undefined),
    who: (room: string): string | undefined => [...seen.values()].findLast(l => l.room === room.trim())?.from,
    asked(room: string, ref: string): string {
      const seq = Number(ref.replace(/^#/, ''))
      return [...seen].find(([, l]) => l.room === room.trim() && l.seq > 0 && l.seq === seq)?.[0] ?? ref.toLowerCase()
    },
  }
}

export async function runLetter(input: SendInput, room: string | undefined, c: SendConfig, run: (argv: string[]) => Promise<Ran>): Promise<{ error: string } | Ran> {
  if (room) {
    const built = buildSendArgv({ ...input, to: undefined, room }, c)
    const r = 'argv' in built ? await run(built.argv) : undefined
    if (r && r.exitCode !== NOT_SENT && !pairTooOld(r)) return r
  }
  const built = buildSendArgv(input, c)
  return 'error' in built ? built : run(built.argv)
}
