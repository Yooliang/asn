import { assert, assertEquals } from "jsr:@std/assert@1";
import { type CloudChannelDeps, handleCloudChannelAccountAction, handleCloudChannelsReport, parseChannelReport } from "./cloud_channels.ts";
import { WEB_DENIED_ACTIONS } from "./web_session.ts";

const AUTH = "Bearer good-token-good-token-good";
const UID = "11111111-1111-1111-1111-111111111111";

function mk(reply: (fn: string, n: number) => unknown, log: Array<[string, Record<string, unknown>]> = []) {
  let n = 0;
  let codes = 0;
  const deps: CloudChannelDeps = {
    rpc: async (fn, args) => { log.push([fn, args]); return { data: reply(fn, n++), error: null }; },
    verifyJwt: async (t) => (t === "good-token-good-token-good" ? { id: UID, email: null, name: null } : null),
    sha256Hex: async (s: string) => "H(" + s + ")",
    newSecrets: () => ({ key: "SECRETKEY", bellTopic: "bell-x" }),
    newJoinCode: () => "JOINCODE" + (codes++),
  };
  return { deps, log };
}

Deno.test("#3534 回報頻道清單：格式合格才收，最多一個標成自己，鍵不重複", () => {
  assertEquals(parseChannelReport({ channels: [{ key: "main", name: " Claude ", self: false }, { key: "asn-dev", name: "asn開發", self: true }] }), [
    { key: "main", name: "Claude", self: false },
    { key: "asn-dev", name: "asn開發", self: true },
  ]);
  assertEquals(parseChannelReport({ channels: [] }), []);
  assertEquals(parseChannelReport({ channels: [{ key: "a", name: "甲" }] }), [{ key: "a", name: "甲", self: false }]);
  for (const bad of [
    null, {}, { channels: "x" },
    { channels: [{ key: "a b", name: "甲" }] },
    { channels: [{ key: "a", name: "" }] },
    { channels: [{ key: "a", name: "甲\n乙" }] },
    { channels: [{ key: "a", name: "x".repeat(61) }] },
    { channels: [{ key: "a", name: "甲" }, { key: "a", name: "乙" }] },
    { channels: [{ key: "a", name: "甲", self: true }, { key: "b", name: "乙", self: true }] },
    { channels: [{ key: "a", name: "甲", self: "yes" }] },
    { channels: Array.from({ length: 51 }, (_, i) => ({ key: "k" + i, name: "n" })) },
  ]) assertEquals(parseChannelReport(bad), null, JSON.stringify(bad));
});

Deno.test("#3534 回報頻道清單：節點只取自金鑰，資料庫拒絕就照錯誤回", async () => {
  const { deps, log } = mk(() => ({ ok: true, count: 1 }));
  const r = await handleCloudChannelsReport(deps, "c-node0001", { node: "someone-else", channels: [{ key: "main", name: "Claude" }] });
  assertEquals(r, { status: 200, body: { ok: true, count: 1 } });
  assertEquals(log, [["asn_cloud_channels_report", { p_node: "c-node0001", p_channels: [{ key: "main", name: "Claude", self: false }] }]]);
  const f = mk(() => ({ error: "forbidden" }));
  assertEquals(await handleCloudChannelsReport(f.deps, "c-node0001", { channels: [] }), { status: 403, body: { error: "forbidden" } });
  const b = mk(() => ({}));
  assertEquals((await handleCloudChannelsReport(b.deps, "c-node0001", { channels: [{ key: "a b", name: "x" }] })).status, 400);
  assertEquals(b.log.length, 0);
});

Deno.test("#3534 列頻道：要登入憑證，使用者取自憑證，回已加入的夥伴名字", async () => {
  const { deps, log } = mk(() => ({
    channels: [
      { key: "main", name: "Claude", self: false, joined: { node: "c-aaaa1111", name: "小華", state: "joined" } },
      { key: "asn-dev", name: "asn開發", self: true, joined: null },
      { key: "other", name: "其他", self: false, joined: { node: "c-bbbb2222", name: "小明", state: "waiting" } },
    ],
  }));
  const r = await handleCloudChannelAccountAction(deps, "cloud_channel_list", { authHeader: AUTH, body: { node: "c-node0001", user: "evil" } });
  assertEquals(r.status, 200);
  assertEquals(log, [["asn_cloud_channel_list", { p_user: UID, p_node: "c-node0001" }]]);
  assertEquals((r.body.channels as unknown[]).length, 3);
  assertEquals((r.body.channels as Array<Record<string, unknown>>)[0].joined, { node: "c-aaaa1111", name: "小華", state: "joined" });
  assertEquals((r.body.channels as Array<Record<string, unknown>>)[2].joined, { node: "c-bbbb2222", name: "小明", state: "waiting" });
  assertEquals((await handleCloudChannelAccountAction(deps, "cloud_channel_list", { authHeader: null, body: { node: "c-node0001" } })).status, 401);
  assertEquals((await handleCloudChannelAccountAction(deps, "cloud_channel_list", { authHeader: AUTH, body: { node: "../x" } })).status, 400);
  const nf = mk(() => ({ error: "not_found" }));
  assertEquals(await handleCloudChannelAccountAction(nf.deps, "cloud_channel_list", { authHeader: AUTH, body: { node: "c-node0001" } }), { status: 404, body: { error: "not_found" } });
});

Deno.test("#3534 帶入頻道：回一次性加入碼，資料庫只收雜湊，名字照帳號名規則整理", async () => {
  const { deps, log } = mk(() => ({ id: "c-cccc3333", name: "小華", expires_at: "x" }));
  const r = await handleCloudChannelAccountAction(deps, "cloud_channel_invite", { authHeader: AUTH, body: { node: "c-node0001", channel: "main", label: " 小華 " } });
  assertEquals(r, { status: 200, body: { ok: true, id: "c-cccc3333", name: "小華", join_code: "JOINCODE0", expires_in: 600 } });
  assertEquals(log.length, 1);
  const args = log[0][1];
  assertEquals([log[0][0], args.p_user, args.p_node, args.p_channel, args.p_label, args.p_device_hash, args.p_bell_topic],
    ["asn_cloud_channel_invite", UID, "c-node0001", "main", "小華", "H(dc-device:JOINCODE0)", "bell-x"]);
  assert(String(args.p_spare_hash).startsWith("H("), "備用欄位也只送雜湊");
  assertEquals(JSON.stringify(log).replace(/H\([^)]*\)/g, "").includes("JOINCODE0"), false, "資料庫不收加入碼明文");
});

Deno.test("#3534 帶入頻道：撞號就換新碼重試；各種拒絕照狀態回；格式不對不碰資料庫", async () => {
  const c = mk((_fn, n) => (n === 0 ? { error: "collision" } : { id: "c-dddd4444", name: "小明" }));
  const r = await handleCloudChannelAccountAction(c.deps, "cloud_channel_invite", { authHeader: AUTH, body: { node: "c-node0001", channel: "asn-dev", label: "小明" } });
  assertEquals(r.body.join_code, "JOINCODE1");
  assertEquals(c.log.length, 2);
  for (const [err, status] of [["not_found", 404], ["self", 409], ["rate_limited", 429], ["too_many", 429], ["tenant_inactive", 403]] as const) {
    const f = mk(() => ({ error: err }));
    assertEquals(await handleCloudChannelAccountAction(f.deps, "cloud_channel_invite", { authHeader: AUTH, body: { node: "c-node0001", channel: "main", label: "x" } }), { status, body: { error: err } });
  }
  const a = mk(() => ({ error: "already_joined", name: "小華" }));
  assertEquals(await handleCloudChannelAccountAction(a.deps, "cloud_channel_invite", { authHeader: AUTH, body: { node: "c-node0001", channel: "main", label: "x" } }), { status: 409, body: { error: "already_joined", name: "小華" } });
  const g = mk(() => ({}));
  for (const bad of [{ node: "c-node0001", channel: "a b", label: "x" }, { node: "c-node0001", channel: "main", label: "" }, { node: "c-node0001", channel: "main" }]) {
    assertEquals((await handleCloudChannelAccountAction(g.deps, "cloud_channel_invite", { authHeader: AUTH, body: bad })).status, 400, JSON.stringify(bad));
  }
  assertEquals(g.log.length, 0);
});

Deno.test("#3534 三個新動作都列在網頁不能做的清單", () => {
  for (const a of ["cloud_channel_list", "cloud_channel_invite", "cloud_channels_report"]) assert(WEB_DENIED_ACTIONS.has(a), a);
});
