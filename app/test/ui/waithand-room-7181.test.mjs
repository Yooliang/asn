import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { mountComponent } from '../helpers/render.mjs'
import { AsnRosterRow } from '../../ui/parts/roster-row.mjs'

const css = postcss.parse(readFileSync(new URL('../../ui/themes/line/line.css', import.meta.url), 'utf8'))
const rightOf = (m, cls, prop) => {
  const el = m.find(cls)
  let got = '0'
  css.walkRules(rule => {
    if (rule.parent.type !== 'root' || !rule.selectors.some(s => s.endsWith(cls) && el.matches(s.replace(':root[data-skin="line"] ', '')))) return
    rule.walkDecls(prop, d => { got = d.value })
  })
  return got
}
const row = (cls, extra) => {
  const m = mountComponent(AsnRosterRow, { name: 'demo', tone: 'danger', ...extra }, { slots: { avatar: () => 'AV' } })
  m.find('button').className = cls
  const got = [rightOf(m, '.asn-waithand', 'margin-right'), rightOf(m, '.b-text', 'padding-right')]
  m.unmount()
  return got
}

test('#7181 清新外觀名單：等你選擇的夥伴沒有時間也沒有未讀時，手的右邊不留空，名字用得到那一塊；有時間或未讀才留 4.3em', () => {
  for (const cls of ['buddy', 'm-buddy']) {
    assert.deepEqual(row(cls, {}), ['0', '0'], cls)
    for (const extra of [{ time: '12:30' }, { unread: 3 }, { time: '12:30', unread: 3 }]) assert.deepEqual(row(cls, extra), ['4.3em', '0'], `${cls} ${JSON.stringify(extra)}`)
  }
})
