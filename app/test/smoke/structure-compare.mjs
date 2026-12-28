const TAB_LABELS = ['夥伴', '對話', '設定', '通知']
const PLUS_ITEMS = ['建立群組', '加入群組／貼邀請碼', '開新夥伴', '新增專案…']

const tabsAero = { place: '上', labels: TAB_LABELS, icons: 0, cur: '對話' }
const tabsModern = { place: '上', labels: TAB_LABELS, icons: 4, cur: '對話' }
const tabsHidden = { place: '藏起', labels: TAB_LABELS, icons: 0, cur: '對話' }
const plus = { place: '頁頭右側', items: PLUS_ITEMS }
const tabsFor = (skin, cur, labels = TAB_LABELS) => ({ place: skin === 'line' ? '下' : '上', labels, icons: skin === 'aero' ? 0 : 4, cur })
const page = (cur, head, blocks, labels) => Object.fromEntries(['aero', 'modern', 'line'].map(skin => {
  const side = { tabs: tabsFor(skin, cur, labels), head, blocks }
  return [skin, { phone: side, narrow: side }]
}))

export const EXPECTED_STRUCTURE = {
  chat: {
    aero: {
      phone: { tabs: tabsAero, head: ['返回', '頭像', '標題', '副標', '更多'] },
      narrow: { tabs: tabsAero, head: ['返回', '頭像', '標題', '副標', '更多'] },
    },
    modern: {
      phone: { tabs: tabsModern, head: ['返回', '名牌（頭像、名字、副標）'] },
      narrow: { tabs: tabsModern, head: ['返回', '名牌（頭像、名字、副標）'] },
    },
    line: {
      phone: { tabs: tabsHidden, head: ['返回', '名牌（名字、副標）', '更多'] },
      narrow: { tabs: tabsHidden, head: ['返回', '名牌（名字、副標）', '喚醒', '更多'] },
    },
  },
  plus: {
    aero: { phone: { plus }, narrow: { plus } },
    modern: { phone: { plus }, narrow: { plus } },
    line: { phone: { plus }, narrow: { plus } },
  },
  roster: page('夥伴', ['頭像', '標題', '副標', '＋'], ['搜尋框', '分組標題', '夥伴列']),
  settings: page('設定', ['頭像', '標題'], ['設定列', '使用指引列']),
  inner: page('個人', ['返回', '標題'], ['內頁內容'], ['夥伴', '對話', '設定', '個人']),
  account: page('帳號', ['返回', '標題'], ['帳號卡'], ['夥伴', '對話', '設定', '帳號']),
  device: page('設備', ['返回', '標題'], ['設備詳情'], ['夥伴', '對話', '設定', '設備']),
  notice: page('通知', ['頭像', '標題'], ['通知氣泡']),
  swipe: Object.fromEntries(['aero', 'modern', 'line'].map(skin => {
    const side = { swipe: { pages: TAB_LABELS, pager: '拖動中' } }
    return [skin, { phone: side, narrow: side }]
  })),
}

export const KNOWN_DIFFS = [
  { page: 'chat', skin: 'line', item: 'head', issue: 3186, tokens: ['喚醒'], why: 'LINE 手機頁頭沒有「喚醒」、窄版有：舊手機頁進對話時不主動查電腦狀態，開過「⋯」選單載入後才出現喚醒，換根後消失' },
]

const flat = (v, path = '', out = {}) => {
  if (Array.isArray(v) || v === null || typeof v !== 'object') { out[path] = JSON.stringify(v); return out }
  for (const [k, x] of Object.entries(v)) flat(x, path ? `${path}.${k}` : k, out)
  return out
}

export const structureDiffs = (a, b) => {
  const [fa, fb] = [flat(a), flat(b)]
  return [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter(k => fa[k] !== fb[k])
    .map(k => `${k}：${fa[k] ?? '（無）'} ≠ ${fb[k] ?? '（無）'}`)
}

export function knownDiffProblems(expected = EXPECTED_STRUCTURE, known = KNOWN_DIFFS) {
  const computed = []
  for (const [page, skins] of Object.entries(expected)) for (const [skin, sides] of Object.entries(skins)) {
    for (const item of Object.keys(sides.phone)) {
      if (JSON.stringify(sides.phone[item]) !== JSON.stringify(sides.narrow[item])) computed.push(`${page}/${skin}/${item}`)
    }
  }
  const listed = known.map(d => `${d.page}/${d.skin}/${d.item}`)
  const problems = []
  for (const k of computed) if (!listed.includes(k)) problems.push(`窄版與手機多了一處沒登記的結構差異：${k}，修掉或登記到已知差異清單並掛修正單`)
  for (const k of listed) if (!computed.includes(k)) problems.push(`已知差異 ${k} 已修好卻還留在清單，清單只准減少，請劃掉這一條`)
  for (const d of known) if (!d.issue || !d.why) problems.push(`已知差異 ${d.page}/${d.skin}/${d.item} 沒掛修正單或沒寫原因`)
  for (const k of new Set([...computed, ...listed])) {
    const [page, skin, item] = k.split('/')
    const sides = expected[page]?.[skin]
    if (!sides) continue
    if (!Array.isArray(sides.phone[item]) || !Array.isArray(sides.narrow[item])) continue
    const differing = [...new Set([...sides.phone[item], ...sides.narrow[item]])]
      .filter(t => sides.phone[item].includes(t) !== sides.narrow[item].includes(t))
    const entries = known.filter(d => `${d.page}/${d.skin}/${d.item}` === k)
    for (const d of entries) for (const t of d.tokens ?? []) {
      if (!differing.includes(t)) problems.push(`已知差異 ${k}（#${d.issue}）的「${t}」已修好卻還留在清單，清單只准減少，請劃掉這一條`)
    }
    const covered = entries.flatMap(d => d.tokens ?? [])
    for (const t of differing) if (!covered.includes(t)) problems.push(`窄版與手機多了一處沒登記的結構差異：${k} 的「${t}」，修掉或登記到已知差異清單並掛修正單`)
  }
  return problems
}

export const STRUCTURE_JS = `
  const structureOf = page => {
    const shownEl = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
    const tabsEl = document.querySelector('.m-tabs');
    const tabBtns = tabsEl ? [...tabsEl.querySelectorAll('button[data-tab]')] : [];
    const tabs = {
      place: !shownEl(tabsEl) ? '藏起' : tabsEl.getBoundingClientRect().bottom > window.innerHeight - 4 ? '下' : '上',
      labels: tabBtns.map(b => b.querySelector('span')?.textContent.trim() ?? ''),
      icons: tabBtns.filter(b => shownEl(b.querySelector('svg'))).length,
      cur: tabBtns.find(b => b.classList.contains('on'))?.querySelector('span')?.textContent.trim() ?? '',
    };
    if (page === 'swipe') {
      const pager = document.querySelector('.nsw-pager');
      const pages = pager ? [...pager.querySelectorAll(':scope > section')].map(el => el.getAttribute('aria-label') || '') : [];
      return { swipe: { pages, pager: pager && pager.classList.contains('dragging') ? '拖動中' : '沒拖動' } };
    }
    if (page === 'plus') {
      const btn = [...document.querySelectorAll('.m-plus-wrap > button')].find(shownEl);
      const head = btn?.closest('.m-head');
      const place = btn && head && btn.getBoundingClientRect().right > head.getBoundingClientRect().right - 60 ? '頁頭右側' : '不在頁頭右側';
      const items = [...document.querySelectorAll('.m-plus-menu button')].filter(shownEl).map(b => b.textContent.trim());
      return { plus: { place, items } };
    }
    const inViewX = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left + r.width / 2 > 0 && r.left + r.width / 2 < window.innerWidth };
    const headSel = page === 'chat' ? '.m-chathead' : ['inner', 'account', 'device'].includes(page) ? '.m-fourth .m-head, .nf-host .m-head' : '.m-head';
    const head = [...document.querySelectorAll(headSel)].find(el => shownEl(el) && inViewX(el));
    const has = sel => !!head && shownEl(head.querySelector(sel));
    const plateParts = [['.m-plate-pic', '頭像'], ['.m-plate-name', '名字'], ['.m-plate-sub', '副標'], ['.m-plate-count', '人數']]
      .filter(([sel]) => has(sel)).map(([, part]) => part);
    const parts = [
      ['.m-back, button[aria-label="返回"]', '返回'],
      [null, plateParts.length ? '名牌（' + plateParts.join('、') + '）' : ''],
      ['.m-head-term', '終端'],
      ['.m-head-offline', '離線名單'],
      ['.m-head-call:not(.m-head-wake)', '通話'],
      ['.m-head-wake', '喚醒'],
      ['.m-chathead > .m-pic, .m-pic', '頭像'],
      ['.m-title', '標題'],
      ['.m-conn', '副標'],
      ['.m-head-more', '更多'],
      ['.m-plus-wrap > button', '＋'],
    ].filter(([sel, part]) => part && (sel === null || has(sel))).map(([, part]) => part);
    const dedup = parts.filter((part, i) => !(part === '頭像' && plateParts.includes('頭像') && i > 1));
    const blockSels = {
      roster: [['搜尋框', '.m-search input, .search input'], ['分組標題', '.m-ghead, .g-head'], ['夥伴列', '.m-buddy, .buddy']],
      settings: [['設定列', '.m-set-list .m-row-btn'], ['使用指引列', '.m-guide-entry .m-row-btn']],
      inner: [['內頁內容', '.m-fourth .m-sheet-body, .nf-host .nf-body']],
      account: [['帳號卡', '.asn-acct']],
      device: [['設備詳情', '.m-dv-info, .dvid']],
      notice: [['通知氣泡', '.m-notice .msg, .nsw-pg[data-page="notice"] .msg']],
    }[page] || [];
    const blocks = blockSels.filter(([part, sel]) => [...document.querySelectorAll(sel)].some(el => shownEl(el) && inViewX(el) && (part !== '內頁內容' || el.textContent.trim()))).map(([part]) => part);
    return blockSels.length ? { tabs, head: dedup, blocks } : { tabs, head: dedup };
  };
  const structureWhy = (page, expected) => {
    const actual = structureOf(page);
    const flatJs = (v, path, out) => {
      if (Array.isArray(v) || v === null || typeof v !== 'object') { out[path] = JSON.stringify(v); return out }
      for (const k of Object.keys(v)) flatJs(v[k], path ? path + '.' + k : k, out);
      return out;
    };
    const fa = flatJs(actual, '', {}), fe = flatJs(expected, '', {});
    const keys = [...new Set([...Object.keys(fa), ...Object.keys(fe)])].filter(k => fa[k] !== fe[k]);
    return keys.length ? '結構對不上（' + keys.map(k => k + ' 實際 ' + (fa[k] ?? '（無）') + '，應為 ' + (fe[k] ?? '（無）')).join('；') + '）' : '';
  };
`
