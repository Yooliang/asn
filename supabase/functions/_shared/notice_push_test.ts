import { assertEquals } from "jsr:@std/assert@1";
import { pushNoticeIfDue } from "./notice_push.ts";
import type { PushDeps } from "./push_ctl.ts";

const USER = "00000000-0000-0000-0000-000000000001";

function rig(opts: { take?: unknown; takeError?: unknown; throws?: boolean; fcm?: boolean } = {}) {
  const calls: string[] = [];
  const sent: string[] = [];
  const deps: PushDeps = {
    rpc: (fn) => {
      calls.push(fn);
      if (opts.throws) return Promise.reject(new Error("boom"));
      if (fn === "asn_relay_take_notice_push") {
        return Promise.resolve({ data: (opts.take ?? { ok: true, push: true }) as Record<string, unknown>, error: opts.takeError ?? null });
      }
      if (fn === "asn_relay_push_recipient_node" || fn === "asn_relay_push_recipient_mail") return Promise.resolve({ data: { user: USER }, error: null });
      return Promise.resolve({ data: { targets: [{ node: "phone", token: "t".repeat(40) }] }, error: null });
    },
    fcm: opts.fcm === false ? null : { send: (t) => { sent.push(t); return Promise.resolve({ status: 200, invalid: false }); } },
  };
  return { deps, calls, sent };
}

Deno.test("資料庫說要推才推：先取用，再照夥伴在等你那一種推給節點擁有者", async () => {
  const r = rig();
  await pushNoticeIfDue(r.deps, "wrk9b2");
  assertEquals(r.calls, ["asn_relay_take_notice_push", "asn_relay_push_recipient_node", "asn_relay_push_targets"]);
  assertEquals(r.sent.length, 1);
});

Deno.test("寄給本人那一種：用信件編號查收件人", async () => {
  const r = rig();
  await pushNoticeIfDue(r.deps, "wrk9b2", "owner_mail", "11111111-1111-1111-1111-111111111111");
  assertEquals(r.calls, ["asn_relay_take_notice_push", "asn_relay_push_recipient_mail", "asn_relay_push_targets"]);
  assertEquals(r.sent.length, 1);
});

Deno.test("本人調成只進通知頁（資料庫回不用推）：一則都不推", async () => {
  for (const take of [{ ok: true, push: false }, { ok: true }, {}]) {
    const r = rig({ take });
    await pushNoticeIfDue(r.deps, "wrk9b2");
    assertEquals(r.calls, ["asn_relay_take_notice_push"]);
    assertEquals(r.sent.length, 0);
  }
});

Deno.test("取用失敗或丟例外：不推、不往外丟", async () => {
  for (const r of [rig({ takeError: { code: "42883" } }), rig({ throws: true })]) {
    await pushNoticeIfDue(r.deps, "wrk9b2");
    assertEquals(r.sent.length, 0);
  }
});

Deno.test("沒設推播秘密：連取用都不問", async () => {
  const r = rig({ fcm: false });
  await pushNoticeIfDue(r.deps, "wrk9b2");
  assertEquals(r.calls, []);
});
