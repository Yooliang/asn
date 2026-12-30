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

test('#7181 清新外觀名單：等你選擇的夥伴沒有時間也沒有未讀時，手的右邊不留空，名字用得到那一塊；有時間時時間在排版流內排在手之後、不再留邊距；只有未讀沒有時間才留 58px', () => {
  for (const cls of ['buddy', 'm-buddy']) {
    assert.deepEqual(row(cls, {}), ['0', '0'], cls)
    assert.deepEqual(row(cls, { time: '12:30' }), ['0', '0'], cls)
    assert.deepEqual(row(cls, { unread: 3 }), ['58px', '0'], cls)
    assert.deepEqual(row(cls, { time: '12:30', unread: 3 }), ['0', '0'], cls)
  }
})
