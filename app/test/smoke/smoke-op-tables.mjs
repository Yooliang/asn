// 夥伴操作進度類探測（smoke-probes/opBox.mjs、opProgress.mjs、bar.mjs）共用的假後台表。
// 探測檔不能 import smoke-lib（見 smoke-registry.mjs）；這支沒有 import 任何東西，探測檔可以放心 import。

// 電腦與手機各自「開一個操作回 op-1；操作清單只有 row 這一筆」（bar.mjs 只要這一組）
export const opOnlyTables = row => ({
  relay_partner_op: { id: 'op-1' }, android_partner_op: { id: 'op-1' },
  relay_partner_ops: { ops: [row] }, android_partner_ops: { ops: [row] },
})

// 再加上：電腦與手機各一台在線的電腦、各有一個 claude 啟動設定（opBox.mjs、opProgress.mjs 用）
export const opPartnerTables = row => ({
  relay_launchers: { machines: [{ node: 'P', online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: [] } }] },
  android_launchers: { machines: [{ node: 'Q', online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: [] } }] },
  ...opOnlyTables(row),
})
