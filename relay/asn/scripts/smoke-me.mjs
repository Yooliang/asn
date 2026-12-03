// 電腦版整合模式的「me」存檔樣板（#2479 清債：原本在十幾個檔各寫一份同樣的 session 物件）。
// 假後台的 store_load 把它當 JSON 字串放在 me 底下；畫面開起來就是這份 session 描述的樣子。
// 這支沒有任何 import：探測檔（scripts/smoke-probes/）可以安全載入，不會跟 smoke-lib 互相等（見 smoke-registry.mjs）。

// tabs＝開著的分頁代號（夥伴 '節點/名字'、群組 'room:…'、設定 '@setting'）；active＝目前的分頁（預設第一個）；
// setting＝右側設定面板開的類別（'' 表示沒開）；extra＝session 以外的存檔欄位（例如 dpMode、bubble），照給的順序放在 winMode 後面
export const deskMe = ({ tabs, active = tabs[0], setting = '', extra = {} }) => ({
  winMode: 'merged',
  ...extra,
  session: { v: 1, tabs: tabs.map(id => ({ id })), active: { id: active }, panel: { guide: '', setting }, windows: [], panelWindows: [] },
})

// 只開著設定分頁、停在某一類（devices、accounts、launch、window、about、look…）
export const settingMe = (setting, extra = {}) => deskMe({ tabs: ['@setting'], setting, extra })

// 假後台表（t）的 store_load 換上指定的 me（JSON 字串）；extra＝同一份存檔裡 me 以外要換的鍵，放在 me 前面
export const storeWithMe = (t, me, extra = {}) => ({ ...t.store_load, values: { ...t.store_load.values, ...extra, me: JSON.stringify(me) } })
