import { expect, test } from 'claude-code/testing'

export type Fake = { exitCode: number; stdout: string; stderr: string }

export const answerReplied = (argv: readonly string[], done: ReadonlySet<string>): Fake | undefined => {
  if (argv[1] !== 'replied') return undefined
  const ids = argv.slice(2).filter(a => !a.startsWith('--'))
  return { exitCode: 0, stdout: JSON.stringify(Object.fromEntries(ids.map(id => [id, done.has(id) ? 'replied' : 'open']))), stderr: '' }
}

export const noteSent = (argv: readonly string[], done: Set<string>) => {
  const at = argv.indexOf('--reply-to')
  if (argv[1] === 'send' && at >= 0 && argv[at + 1]) done.add(argv[at + 1] as string)
}

test('假的命令列：寄過帶 --reply-to 的信就答已回，沒寄的答未回，其他子命令不理', () => {
  const done = new Set<string>()
  noteSent(['cli', 'send', '--to', 'X', '--reply-to', 'a1'], done)
  noteSent(['cli', 'status', '--reply-to', 'zz'], done)
  expect(JSON.parse(answerReplied(['cli', 'replied', 'a1', 'b2', '--json'], done)?.stdout ?? '{}')).toEqual({ a1: 'replied', b2: 'open' })
  expect(answerReplied(['cli', 'send'], done)).toBeUndefined()
})
