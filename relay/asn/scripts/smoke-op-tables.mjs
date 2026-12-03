// 夥伴操作進度類探測（smoke-probes/opBox.mjs、opProgress.mjs）共用的假後台表：
// 電腦與手機各一台在線的電腦、各有一個 claude 啟動設定；開一個操作回 op-1；操作清單只有 row 這一筆。
// 探測檔不能 import smoke-lib（見 smoke-registry.mjs）；這支沒有 import 任何東西，探測檔可以放心 import。
export const opPartnerTables = row => ({
  relay_launchers: { machines: [{ node: 'P', online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: [] } }] },
  android_launchers: { machines: [{ node: 'Q', online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: [] } }] },
  relay_partner_op: { id: 'op-1' }, android_partner_op: { id: 'op-1' },
  relay_partner_ops: { ops: [row] }, android_partner_ops: { ops: [row] },
})
