import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { DEVICE_PAIR_ACTIONS, DEVICE_PAIR_SIGNABLE_ACTIONS, handleDevicePairAction } from "./device_pair.ts";

const me = { id: "wrk9b2" };
const PUB = "a".repeat(43);
function mk(data: unknown = { ok: true }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rung: string[] = [];
  return {
    calls, rung,
    deps: { rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data: data as never, error: null }; }, ring: async (t: string) => { rung.push(t); } },
  };
}

Deno.test("動作只有上傳公鑰、通知、要綁定短碼，都用節點金鑰（不再手動配對）", () => {
  assertEquals([...DEVICE_PAIR_ACTIONS].sort(), ["device_key_alert", "device_key_bind_start", "device_key_publish"]);
  assertEquals([...DEVICE_PAIR_SIGNABLE_ACTIONS], ["device_key_publish"]);
});

Deno.test("#4072 帶本人簽章的上傳走簽章版、敲門鈴；沒簽章照舊版函式、不擋", async () => {
  const signed = mk({ ok: true, bell_topics: ["bell-x"] });
  assertEquals((await handleDevicePairAction(signed.deps, me, "device_key_publish", { sign_pub: PUB }, "u-1")).status, 200);
  assertEquals(signed.calls[0], { fn: "asn_relay_device_key_publish_signed", args: { p_node: me.id, p_sign_pub: PUB, p_platform: null, p_signed_user: "u-1" } });
  assertEquals(signed.rung, ["bell-x"]);
  const plain = mk();
  assertEquals((await handleDevicePairAction(plain.deps, me, "device_key_publish", { sign_pub: PUB, platform: "desktop" }, null)).status, 200);
  assertEquals(plain.calls[0].fn, "asn_relay_device_key_publish");
});

Deno.test("#4072 已帶證明的公鑰沒簽章換不掉：回 409 sign_required", async () => {
  const m = mk({ error: "sign_required" });
  const r = await handleDevicePairAction(m.deps, me, "device_key_publish", { sign_pub: PUB }, null);
  assertEquals(r.status, 409);
  assertEquals((r.body as { error: string }).error, "sign_required");
});

Deno.test("上傳公鑰：格式要對", async () => {
  const m = mk();
  assertEquals((await handleDevicePairAction(m.deps, me, "device_key_publish", { sign_pub: PUB }, null)).status, 200);
  assertEquals(m.calls[0].args, { p_node: me.id, p_sign_pub: PUB });
  const bad = mk();
  assertEquals((await handleDevicePairAction(bad.deps, me, "device_key_publish", { sign_pub: "x" }, null)).status, 400);
  assertEquals(bad.calls.length, 0);
});

Deno.test("上傳公鑰：platform 選填，只收 desktop／android，其他值 400；沒帶時不傳 p_platform（舊版照常）", async () => {
  for (const platform of ["desktop", "android"]) {
    const m = mk();
    assertEquals((await handleDevicePairAction(m.deps, me, "device_key_publish", { sign_pub: PUB, platform }, null)).status, 200);
    assertEquals(m.calls[0].args, { p_node: me.id, p_sign_pub: PUB, p_platform: platform });
  }
  const none = mk();
  assertEquals((await handleDevicePairAction(none.deps, me, "device_key_publish", { sign_pub: PUB, platform: null }, null)).status, 200);
  assertEquals(none.calls[0].args, { p_node: me.id, p_sign_pub: PUB });
  for (const platform of ["ios", "", "Android", 7, {}]) {
    const bad = mk();
    assertEquals((await handleDevicePairAction(bad.deps, me, "device_key_publish", { sign_pub: PUB, platform }, null)).status, 400, JSON.stringify(platform));
    assertEquals(bad.calls.length, 0);
  }
});

Deno.test("通知：只收對方節點、種類、指紋；寄出後敲門鈴", async () => {
  const m = mk({ ok: true, notify: "sent", bell_topics: ["bell-a"] });
  const r = await handleDevicePairAction(m.deps, me, "device_key_alert", { peer: "hom7a1", kind: "first", fp: "0123456789abcdef", extra: "丟掉" }, null);
  assertEquals(r.body, { notify: "sent" });
  assertEquals(m.calls[0].args, { p_node: me.id, p_peer: "hom7a1", p_kind: "first", p_fp: "0123456789abcdef" });
  assertEquals(m.rung, ["bell-a"]);
  const again = mk({ ok: true, notify: "sent", bell_topics: [] });
  assertEquals((await handleDevicePairAction(again.deps, me, "device_key_alert", { peer: "hom7a1", kind: "repaired", fp: "0123456789abcdef" }, null)).status, 200);
  assertEquals(again.calls[0].args.p_kind, "repaired");
  for (const b of [{ peer: "../x", kind: "first", fp: "0123456789abcdef" }, { peer: "x", kind: "other", fp: "0123456789abcdef" }, { peer: "x", kind: "changed", fp: "XYZ" }, { peer: "x", kind: "first" }]) {
    const bad = mk();
    assertEquals((await handleDevicePairAction(bad.deps, me, "device_key_alert", b, null)).status, 400, JSON.stringify(b));
    assertEquals(bad.calls.length, 0);
  }
});

Deno.test("舊的配對動作不在了", async () => {
  for (const a of ["device_pair_start", "device_pair_list", "device_pair_decide", "device_pair_close"]) {
    assertEquals((await handleDevicePairAction(mk().deps, me, a, {}, "u")).status, 404, a);
  }
});

Deno.test("#4075 綁定短碼：只用節點代號與請求裡的公鑰；短碼只以雜湊交給資料庫；簽章標頭不影響", async () => {
  const m = mk({ expires_at: "x" });
  const hashed: string[] = [];
  const deps = { ...m.deps, newUserCode: () => "ABCD-2345", sha256Hex: async (s: string) => { hashed.push(s); return "FIXED-HASH"; } };
  const r = await handleDevicePairAction(deps, me, "device_key_bind_start", { sign_pub: PUB, p_node: "別人", node: "別人" }, "u-1");
  assertEquals(r.status, 200);
  assertEquals(m.calls[0], { fn: "asn_device_key_bind_start", args: { p_node: me.id, p_sign_pub: PUB, p_user_hash: "FIXED-HASH" } });
  assertEquals(hashed, ["dc-user:ABCD-2345"]);
  assertEquals(JSON.stringify(m.calls[0].args).includes("ABCD"), false);
  assertEquals(r.body.user_code, "ABCD-2345");
  assertEquals(r.body.verify_url, "https://myasn.app/link/");
  assertEquals(String(r.body.verify_url).includes("ABCD"), false);
  const bad = mk();
  assertEquals((await handleDevicePairAction({ ...bad.deps, newUserCode: () => "ABCD-2345", sha256Hex: async (s: string) => s }, me, "device_key_bind_start", { sign_pub: "x" }, null)).status, 400);
  assertEquals(bad.calls.length, 0);
});
