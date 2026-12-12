// 設定表單的統一風格與「更新」頁的排版：
// 1. 勾選框那條規則（label.chk）原本沒生效，是因為權重輸給設定表單的 label 規則——改成「真的掛載元件、把 style.css 放進文件、
//    查實際計算出來的樣式」，不再自己算權重；以後有人把規則改輸掉，計算出來的排法會變，測試會紅。
// 2. 更新頁是一張卡片：勾選框＋文字同一行、下一行「立即檢查」＋狀態、再下面是更新記錄（用 DOM 順序查，不切字串）。
// （#1763 T5：原本讀 style.css 做正規表示式＋自算權重、再把 SSR 輸出的字串切開。尺寸、溢出等 node 算不出來的由 smoke 探針負責。）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { formatCheckTime, updateStatus } from '../../ui/lib/update/update.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const css = (styleCss() + '\n' + fs.readFileSync(new URL('../../ui/themes/base/kit.css', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')

const state = (over = {}) => ({
  autoCheck: true, version: '0.1.13', log: [],
  upd: { checking: false, installing: false, manual: '', status: updateStatus({ lastCheck: 0, current: '0.1.13' }) },
  accounts: { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', trustOwn: false, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } },
  ...over,
})

// 掛載設定表單，並把真的 style.css 放進同一份文件（happy-dom 不排版，但會依選擇器、權重、順序算出 getComputedStyle）
const mountWithCss = (catKey, st = state(), extra = {}) => {
  const m = mountComponent(SettingsPanel, { st, catKey, ...extra })
  const style = m.document.createElement('style')
  style.textContent = css
  m.document.head.appendChild(style)
  const cs = (el) => m.window.getComputedStyle(el)
  const unmount = () => { style.remove(); m.unmount() }
  return { ...m, cs, unmount }
}
const withMount = async (catKey, st, fn, extra) => {
  const m = mountWithCss(catKey, st, extra)
  try { return await fn(m) } finally { m.unmount() }
}

// 在設定表單根（.list.settings）裡放一個測試用元素，查它實際算出來的樣式
const probe = (m, html) => {
  const host = m.find('.settings')
  const wrap = m.document.createElement('div')
  wrap.innerHTML = html
  const el = wrap.firstElementChild
  host.appendChild(el)
  return el
}

test('計算樣式的探測方法本身：同一個設定表單裡，一般 label 是直排、label.chk 是橫排——兩條規則真的在互相競爭', async () => {
  await withMount('update', state(), (m) => {
    const plain = probe(m, '<label><span>名稱</span><input type="text"></label>')
    assert.equal(m.cs(plain).flexDirection, 'column', '一般 label 照設定表單規則直排')
    const chk = probe(m, '<label class="chk"><input type="checkbox"><span>名稱</span></label>')
    assert.equal(m.cs(chk).flexDirection, 'row', 'label.chk 贏過直排規則')
    // 探測方法有效：拿掉 chk 這個 class，同一個 label 就掉回直排
    chk.classList.remove('chk')
    assert.equal(m.cs(chk).flexDirection, 'column', '沒有 chk class 時回到直排（證明排法來自 label.chk 規則）')
  })
})

test('勾選框那行（label.chk）的排版，實際計算出來要贏過設定表單的直排 label 規則', async () => {
  await withMount('update', state(), (m) => {
    const s = m.cs(probe(m, '<label class="chk"><input type="checkbox"><span>名稱</span></label>'))
    assert.equal(s.display, 'flex')
    assert.equal(s.flexDirection, 'row', '勾選框與文字同一行')
    assert.equal(s.alignItems, 'center')
    // 所有會把設定 label 排成直的選擇器，都不能讓 chk 變直
    const col = m.cs(probe(m, '<label><span>x</span></label>'))
    assert.equal(col.flexDirection, 'column')
    assert.notEqual(s.flexDirection, col.flexDirection)
  })
})

test('開關不被 `.settings input` 之類的通用規則撐亂：整列是一顆沒有外框的按鈕，軌道 44×26、旋鈕 20（#2718）', async () => {
  await withMount('update', state(), (m) => {
    const sw = m.find('button[role=switch]')
    assert.ok(sw, '自動檢查更新是開關')
    const s = m.cs(sw)
    assert.ok(['0', '0px'].includes(s.borderTopWidth), `按鈕沒有外框，實際是「${s.borderTopWidth}」`)
    assert.equal(s.display, 'flex')
    const track = m.find('.asn-switch-track', sw), knob = m.find('.asn-switch-knob', sw)
    assert.equal(m.cs(track).width, '44px'); assert.equal(m.cs(track).height, '26px')
    assert.equal(m.cs(knob).width, '20px'); assert.equal(m.cs(knob).height, '20px')
  })
})

test('表單元件統一：下拉、文字輸入、多行輸入同一套外框', async () => {
  await withMount('look', undefined, (m) => {
    const els = [probe(m, '<select><option>a</option></select>'), probe(m, '<input type="text">'), probe(m, '<textarea></textarea>')]
    const want = m.cs(els[0])
    // --line 的實際色：拿一個直接寫 border:1px solid var(--line) 的對照元素算出來（不寫死色碼，換主題也不用改測試）
    const line = m.cs(probe(m, '<div style="border:1px solid var(--line)"></div>')).borderTopColor
    assert.notEqual(line, '', '對照元素的 var(--line) 有解出顏色')
    for (const el of els) {
      const s = m.cs(el)
      assert.equal(s.borderTopWidth, '1px', `${el.tagName} 外框 1px`)
      assert.equal(s.borderTopStyle, 'solid', `${el.tagName} 實線外框`)
      assert.equal(s.borderTopLeftRadius, '4px', `${el.tagName} 圓角 4px`)
      assert.equal(s.borderTopLeftRadius, want.borderTopLeftRadius)
      // border:1px solid var(--line) 要真的解出一個顏色，不是空字串（空字串＝變數沒解開或樣式沒套到）
      assert.notEqual(s.borderTopColor, '', `${el.tagName} 外框顏色不能是空字串`)
      assert.equal(s.borderTopColor, line, `${el.tagName} 外框顏色要解成 --line 的值（實際「${s.borderTopColor}」）`)
      assert.equal(s.borderTopColor, want.borderTopColor, `${el.tagName} 外框顏色一致`)
    }
    assert.notEqual(m.cs(probe(m, '<input type="checkbox">')).borderTopLeftRadius, '4px')
  }, {})
})

// ---------- 更新頁的版面 ----------
// a 在 b 前面（文件順序）
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & 4)   // DOCUMENT_POSITION_FOLLOWING

test('更新頁：一張卡片——開關（字在左、開關在右，同一顆按鈕）、下一行立即檢查＋狀態、最後才是更新記錄', async () => {
  await withMount('update', state(), (m) => {
    const card = m.find('section.set-card.asn-update-card')   // 更新頁搬進共用元件 AsnUpdatePanel（#1763 C2），專屬 class 由 upd-card 改名 asn-update-card
    assert.ok(card, '更新頁是一張 set-card asn-update-card')
    const label = m.find('button[role=switch]', card)
    assert.ok(label, '開關在卡片裡')
    const box = m.find('.asn-switch-track', label)
    const text = m.find('.asn-switch-txt', label)
    assert.ok(box && text && text.textContent.trim() === '自動檢查更新', '文字在左、開關在右，同一顆按鈕')
    assert.equal(label.getAttribute('aria-label'), '自動檢查更新')
    assert.ok(before(text, box))
    const row = m.find('.upd-row', card)
    const btn = m.findByText('立即檢查', 'button', row)
    const status = m.find('.upd-status', row)
    assert.ok(row && btn && status, '按鈕與狀態在同一行容器裡，且都在卡片裡面')
    assert.ok(before(label, btn) && before(btn, status), '開關 → 立即檢查 → 狀態')
    // 含這段字的最內層元素（findByText 的 '*' 會先抓到最外層）
    const logTitle = m.findAll('*').filter((x) => x.textContent.includes('版本更新記錄')).at(-1)
    assert.ok(logTitle, '有版本更新記錄')
    assert.ok(!card.contains(logTitle), '更新記錄不在卡片裡')
    assert.ok(before(status, logTitle), '更新記錄在最後')
    assert.equal(m.cs(card).flexDirection, 'column')
    assert.equal(m.cs(label).display, 'flex')
    assert.notEqual(m.cs(label).flexDirection, 'column', '字與開關同一行（不直排）')
    assert.equal(m.cs(row).display, 'flex')
    assert.notEqual(m.cs(row).flexDirection, 'column', '按鈕與狀態同一行（不直排）')
  })
})

test('更新頁狀態文字：目前版本、最後檢查時間、已是最新／有新版／檢查中／失敗', () => {
  const now = new Date(2026, 9, 21, 15, 0).getTime()
  const at = new Date(2026, 9, 21, 14, 3).getTime()
  const base = { current: '0.1.13', lastCheck: at }
  assert.deepEqual(updateStatus(base, now), { tone: 'ok', head: '已是最新版', lines: ['目前版本 0.1.13', '最後檢查：今天 14:03'] })
  assert.equal(updateStatus({ current: '0.1.13' }, now).tone, 'idle')
  assert.deepEqual(updateStatus({ current: '0.1.13' }, now).lines, ['目前版本 0.1.13', '尚未檢查過'])
  const nw = updateStatus({ ...base, phase: 'available', info: { version: '0.1.14' } }, now)
  assert.equal(nw.tone, 'new'); assert.match(nw.head, /0\.1\.14/)
  assert.equal(updateStatus({ ...base, checking: true }, now).head, '檢查中…')
  assert.equal(updateStatus({ ...base, installing: true }, now).tone, 'busy')
  const er = updateStatus({ ...base, error: '連不上' }, now)
  assert.equal(er.tone, 'err'); assert.match(er.head, /連不上/)
  assert.equal(formatCheckTime(new Date(2026, 9, 19, 9, 5).getTime(), now), '10/19 09:05')
  assert.equal(formatCheckTime(0, now), '')
  assert.equal(formatCheckTime(NaN, now), '')
})

test('其他開／關的設定（登入時自動啟動、允許別台設備替這台切換帳號）也是同一個開關元件（#2718）', async () => {
  await withMount('update', state(), (m) => {
    assert.equal(m.findAll('button[role=switch]').length, 1)
    assert.equal(m.findAll('input[type=checkbox]').length, 0)
  })
  await withMount('window', { ...state(), autostart: { supported: true, on: false, busy: false }, closeTo: 'tray', trayOk: true }, (m) => {
    const l = m.findAll('button[role=switch]').find((x) => x.getAttribute('aria-label') === '登入時自動啟動 ASN')
    assert.ok(l, '登入時自動啟動是開關')
    assert.equal(l.getAttribute('aria-checked'), 'false')
    assert.notEqual(m.cs(l).flexDirection, 'column')
  })
  const dev = state({ devices: [{ key: 'H', label: '家用機', self: true, kind: '電腦', online: true, onlineText: '在線', reportedText: '', empty: '', vendors: [] }].map(withIdentity) })
  await withMount('devices', dev, (m) => {
    const l = m.findAll('button[role=switch]').find((x) => x.textContent.includes('允許別台設備替這台切換帳號'))
    assert.ok(l, '允許別台設備替這台切換帳號是開關')
    assert.notEqual(m.cs(l).flexDirection, 'column')
  }, { dev: 'H' })
})
