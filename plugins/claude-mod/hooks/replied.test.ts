import { expect, test } from 'claude-code/testing'
import { askArgv, createAsker, isKnown, isReplied, parseAnswers, whyLine } from './replied'

const A = '11111111-2222-3333-4444-555555555555'
const B = '22222222-2222-3333-4444-555555555555'
const C = '33333333-2222-3333-4444-555555555555'

test('問的指令：只收合格編號、去重、帶 --json；沒有路徑或沒有編號就不問', () => {
  expect(askArgv('C:/asn-cli.exe', [A, A, '../x', 'a b', B])).toEqual(['C:/asn-cli.exe', 'replied', A, B, '--json'])
  expect(askArgv('', [A])).toBeUndefined()
  expect(askArgv('C:/asn-cli.exe', ['../x'])).toBeUndefined()
})

test('解析：已回、未回、查無各自對上；缺的編號當問不到', () => {
  const m = parseAnswers([A, B, C], 0, JSON.stringify({ [A]: 'replied', [B]: 'open' }))
  expect([m.get(A), m.get(B), m.get(C)]).toEqual(['replied', 'open', 'down'])
  const g = parseAnswers([A], 0, JSON.stringify({ [A]: 'unknown' }))
  expect(g.get(A)).toBe('gone')
})

test('問不到分三種：舊版沒有子命令、跑不起來或輸出壞掉、查無', () => {
  expect(parseAnswers([A], 1, '', '不認得的子命令 replied\n用法').get(A)).toBe('old')
  expect(parseAnswers([A], 4, '', '錯誤：身分').get(A)).toBe('down')
  expect(parseAnswers([A], 0, 'not json').get(A)).toBe('down')
  expect(parseAnswers([A], 0, '[]').get(A)).toBe('down')
  const text = whyLine(parseAnswers([A, B], 1, '', '不認得的子命令 replied'), [A, B]) ?? ''
  expect(text).toContain('太舊')
  expect(whyLine(parseAnswers([A], 0, JSON.stringify({ [A]: 'unknown' })), [A]) ?? '').toContain('查無')
  expect(whyLine(parseAnswers([A], 0, JSON.stringify({ [A]: 'replied' })), [A])).toBeUndefined()
})

test('已回與已知的判斷：問不到與查無都不算已回', () => {
  const m = parseAnswers([A, B, C], 0, JSON.stringify({ [A]: 'replied', [B]: 'open', [C]: 'unknown' }))
  expect([isReplied(m, A), isReplied(m, B), isReplied(m, C)]).toEqual([true, false, false])
  expect([isKnown(m, A), isKnown(m, B), isKnown(m, C)]).toEqual([true, true, false])
})

test('問的函式：跑得出來就解析；丟例外、沒路徑都回問不到，不拋錯', async () => {
  const ok = createAsker(async () => 'cli', async argv => ({ exitCode: 0, stdout: JSON.stringify({ [argv[2] as string]: 'replied' }) }))
  expect((await ok([A])).get(A)).toBe('replied')
  const boom = createAsker(async () => 'cli', async () => { throw new Error('x') })
  expect((await boom([A])).get(A)).toBe('down')
  const none = createAsker(async () => undefined, async () => ({ exitCode: 0, stdout: '{}' }))
  expect((await none([A])).get(A)).toBe('down')
})
