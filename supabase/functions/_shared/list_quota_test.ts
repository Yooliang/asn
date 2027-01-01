import { assertEquals } from "jsr:@std/assert@1";
import type { RpcFn } from "./account_me.ts";
import { withListQuota } from "./list_quota.ts";

const Q = { state: "exhausted", window: "five_hour", resets_at: "2026-12-27T14:30:00Z", read_at: "2026-12-27T12:10:00Z" };
const MEMBERS = [{ id: "N", agents: [{ name: "小甲", partner_id: "p_1" }, { name: "別人的", partner_id: "p_9" }], offline_agents: [{ name: "小乙", partner_id: "p_2" }] }];

Deno.test("#1917 名單的額度：沒帶 quota=1 就不查，名單一字不變", async () => {
  let calls = 0;
  const db: RpcFn = () => { calls += 1; return Promise.resolve({ data: { p_1: { quota: Q } }, error: null }); };
  for (const asked of [null, "", "0", "true"]) assertEquals(await withListQuota(db, "N", MEMBERS, asked), MEMBERS);
  assertEquals(calls, 0);
});

Deno.test("#1917 名單的額度：一次查完，查得到的才多 quota 欄，其他夥伴不動", async () => {
  const calls: unknown[] = [];
  const db: RpcFn = (fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { p_1: { quota: Q }, p_2: { quota: Q } }, error: null }); };
  assertEquals(await withListQuota(db, "N", MEMBERS, "1"), [{ id: "N", agents: [{ name: "小甲", partner_id: "p_1", quota: Q }, { name: "別人的", partner_id: "p_9" }], offline_agents: [{ name: "小乙", partner_id: "p_2", quota: Q }] }]);
  assertEquals(calls, [["asn_relay_partner_quotas", { p_node: "N" }]]);
});

Deno.test("#1917 名單的額度：資料庫還沒有這支、出錯、太久，名單照給", async () => {
  assertEquals(await withListQuota(() => Promise.resolve({ data: null, error: { message: "boom" } }), "N", MEMBERS, "1"), MEMBERS);
  assertEquals(await withListQuota(() => Promise.reject(new Error("down")), "N", MEMBERS, "1"), MEMBERS);
  let release = () => {};
  const slow: RpcFn = () => new Promise((done) => { release = () => done({ data: {}, error: null }); });
  assertEquals(await withListQuota(slow, "N", MEMBERS, "1", 5), MEMBERS);
  release();
});
