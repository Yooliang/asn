import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const css = fs.readFileSync(new URL('../../ui/parts/style-shell.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const ruleOf = selector => {
  const at = css.split('\n').find(line => line.startsWith(selector + '{'))
  assert.ok(at, selector)
  return Object.fromEntries(at.slice(selector.length + 1, -1).split(';').filter(Boolean).map(part => {
    const i = part.indexOf(':')
    return [part.slice(0, i).trim(), part.slice(i + 1).trim()]
  }))
}

const shrinkOf = rule => {
  if (rule.flex === 'none') return 0
  const parts = String(rule.flex || '').split(/\s+/)
  return parts.length > 1 ? Number(parts[1]) : 1
}

const nickMinOf = (rule, basis) => {
  const value = String(rule['min-width'] || '0')
  const capped = value.match(/^min\(([\d.]+)em,max-content\)$/)
  if (capped) return Math.min(Number(capped[1]) * 14, basis)
  const plain = value.match(/^([\d.]+)em$/)
  return plain ? Number(plain[1]) * 14 : 0
}

test('#8379 清單拖到最窄時名字先保住：狀態、上下文百分比與標籤先縮，名字至少留四個字寬', () => {
  const nick = ruleOf('.b-line .b-nick')
  assert.equal(nick['min-width'], 'min(4em,max-content)', '名字保底四個字，但比四字短的名字不能被撐成四字寬')
  for (const selector of ['.b-st,.b-ctx,.b-line .term-tag']) {
    const rule = ruleOf(selector)
    assert.ok(shrinkOf(rule) > shrinkOf(nick), selector + ' 要比名字先縮，不能寫死不讓位')
    assert.equal(rule['min-width'], '0', selector + ' 要縮得下去')
    assert.equal(rule.overflow, 'hidden', selector)
    assert.equal(rule['text-overflow'], 'ellipsis', selector + ' 縮掉的部分要用刪節號表示')
    assert.equal(rule['white-space'], 'nowrap', selector)
  }
})

test('#8379 最窄清單的寬度分配：名字旁有狀態與上下文百分比時，名字仍分得到四個字寬', () => {
  const nick = ruleOf('.b-line .b-nick')
  const side = ruleOf('.b-st,.b-ctx,.b-line .term-tag')
  const lineW = 170
  const gap = 8
  const items = [
    { basis: 120, shrink: shrinkOf(nick), min: nickMinOf(nick, 120) },
    { basis: 72, shrink: shrinkOf(side), min: 0 },
    { basis: 70, shrink: shrinkOf(side), min: 0 },
  ]
  let overflow = items.reduce((sum, item) => sum + item.basis, 0) + gap * (items.length - 1) - lineW
  const widths = items.map(item => item.basis)
  while (overflow > 0.01) {
    const active = items.map((item, i) => ({ item, i })).filter(({ item, i }) => item.shrink > 0 && widths[i] > item.min)
    assert.ok(active.length, '縮到沒人能讓位時還溢出，就是名字被擠掉的舊行為')
    const total = active.reduce((sum, { item, i }) => sum + item.shrink * widths[i], 0)
    for (const { item, i } of active) {
      const cut = Math.min(widths[i] - item.min, overflow * item.shrink * widths[i] / total)
      widths[i] -= cut
      overflow -= cut
    }
  }
  assert.ok(widths[0] >= 4 * 14, '名字寬度 ' + widths[0].toFixed(1) + ' 要至少四個字')
})

test('#8379 清單夠寬時短名字照原寬：名字框不被保底寬度撐開，狀態不被往右推', () => {
  const nick = ruleOf('.b-line .b-nick')
  const nameW = Math.max(28, nickMinOf(nick, 28))
  assert.equal(nameW, 28, '兩字名字在寬清單下名字框要是兩字寬，不是四字寬')
})
