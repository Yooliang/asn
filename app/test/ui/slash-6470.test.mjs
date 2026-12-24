import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applySlash, slashDone, slashOptions, slashQuery } from '../../ui/lib/chat/slash.mjs'

const cmd = (name, source = 'builtin', description = '') => ({ name, source, description })
const LIST = {
  commands: [cmd('mobile', 'plugin', '用手機接著做'), cmd('compact', 'builtin', '壓縮目前的對話'), cmd('release', 'user'), cmd('model', 'builtin', '切換模型'), cmd('team:model', 'plugin'), cmd('odd', 'later'), cmd('jira:find', 'mcp'), cmd('effort')],
  models: ['default', 'sonnet', 'opus', 'opus[1m]'],
}
const names = q => slashOptions(LIST, q).map(o => o.label)
const at = (text, caret = text.length) => slashQuery(text, caret)

test('#6470 開在最前面、只有一行的 / 才算；跟電腦端認指令的規則一致', () => {
  for (const [text, query] of [['/', ''], ['  /mo', 'mo'], ['/a:b', 'a:b'], ['/plugin:run_x-1', 'plugin:run_x-1'], [`/${'a'.repeat(64)}`, 'a'.repeat(64)], ['/x\n', undefined]]) assert.equal(at(text)?.query, query, JSON.stringify(text))
  for (const text of ['', 'compact', 'a/b', '1/2', '/usr/bin', '//x', '／mo', '請 /compact', 'hi\n/mo', '/a\nb', '/a.b', '/中文', '/a\u0007', '/a\u2028b', `/${'a'.repeat(65)}`, 'https://a.b/c']) assert.equal(at(text), null, JSON.stringify(text))
})

test('#6470 游標要在指令名裡：在 / 前面或後面的說明裡都不算，篩選只看游標前的字', () => {
  assert.equal(at('/compact', 0), null)
  assert.equal(at('  /compact', 2), null)
  assert.equal(at('/compact', 1).query, '')
  assert.equal(at('/compact', 4).query, 'com')
  assert.equal(at('/compact now', 8).query, 'compact')
  assert.equal(at('/compact now', 9), null)
  assert.equal(at('/usr/bin', 3), null)
  assert.equal(at('/compact\n第二行', 4), null)
})

test('#6470 沒打字時照來源分組、組名只在每組第一個，組內照 Claude 給的順序', () => {
  assert.deepEqual(slashOptions(LIST, at('/')).map(o => [o.head, o.label]), [
    ['內建', '/compact'], ['', '/model'], ['', '/effort'], ['我自己的', '/release'], ['外掛', '/mobile'], ['', '/team:model'], ['MCP', '/jira:find'], ['其他', '/odd'],
  ])
  assert.equal(slashOptions(LIST, at('/')).find(o => o.value === 'compact').desc, '壓縮目前的對話')
})

test('#6470 打了字：開頭相符（冒號後面也算）在前，其他包含的在後，不分大小寫、不顯示組名', () => {
  assert.deepEqual(names(at('/mo')), ['/model', '/mobile', '/team:model'])
  assert.deepEqual(names(at('/MOD')), ['/model', '/team:model'])
  assert.deepEqual(names(at('/e')), ['/effort', '/compact', '/model', '/release', '/mobile', '/team:model'].filter(n => n.includes('e')))
  assert.ok(slashOptions(LIST, at('/mo')).every(o => o.head === ''))
  assert.deepEqual(names(at('/zzz')), [])
  assert.deepEqual(slashOptions({ commands: [cmd('config'), cmd('jira:find', 'mcp')] }, at('/fi')).map(o => o.label), ['/jira:find', '/config'])
  assert.deepEqual(slashOptions(null, at('/')), [])
})

test('#6470 /model 後面列可選模型；沒有 model 這個指令、沒有模型、其他指令都不列', () => {
  const q = at('/model ')
  assert.equal(q.kind, 'model')
  assert.deepEqual(slashOptions(LIST, q).map(o => [o.head, o.label]), [['可以切換的模型', 'default'], ['', 'sonnet'], ['', 'opus'], ['', 'opus[1m]']])
  assert.deepEqual(names(at('/model op')), ['opus', 'opus[1m]'])
  assert.deepEqual(slashOptions({ ...LIST, commands: [cmd('compact')] }, q), [])
  assert.deepEqual(slashOptions({ ...LIST, models: [] }, q), [])
  assert.equal(at('/effort '), null)
  assert.equal(at('/model opus '), null)
})

test('#6470 選了指令填「/指令 」、游標在空白後面；後面已經打的字留著；選模型不加空白', () => {
  assert.deepEqual(applySlash('/ef', at('/ef'), 'effort'), { text: '/effort ', caret: 8 })
  assert.deepEqual(applySlash('  /co 重點留著', at('  /co 重點留著', 5), 'compact'), { text: '  /compact 重點留著', caret: 11 })
  assert.deepEqual(applySlash('/model op', at('/model op'), 'opus[1m]'), { text: '/model opus[1m]', caret: 15 })
})

test('#6470 已經打完整的那一項才算打完', () => {
  assert.equal(slashDone('/compact', at('/compact'), 'compact'), true)
  assert.equal(slashDone(' /compact ', at(' /compact ', 9), 'compact'), true)
  assert.equal(slashDone('/comp', at('/comp'), 'compact'), false)
  assert.equal(slashDone('/model opus', at('/model opus'), 'opus'), true)
  assert.equal(slashDone('/model op', at('/model op'), 'opus'), false)
})
