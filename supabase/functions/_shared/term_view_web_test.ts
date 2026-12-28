import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleTermViewAction, STOP_REASONS, type TermViewDeps, WEB_ENDED } from "./term_view_ctl.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const PUB = "w".repeat(43);
const me = { id: "hom7a1" };

const rig = (reply: (fn: string, args: Record<string, unknown>) => unknown) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: TermViewDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: reply(fn, args) as never, error: null });
    },
    ring: () => Promise.resolve(),
  };
  return { deps, calls };
};

Deno.test("#8538 web_ended 只由後台寫：被看的電腦回報結束不能用它，不打資料庫；原本的原因照收", async () => {
  assertEquals(WEB_ENDED, "web_ended");
  assert(!STOP_REASONS.includes(WEB_ENDED));
  const bad = rig(() => ({ ok: true }));
  assertEquals((await handleTermViewAction(bad.deps, me, "term_view_stop", { id: ID, reason: WEB_ENDED }, null)).status, 400);
  assertEquals(bad.calls.length, 0);
  const ok = rig(() => ({ ok: true }));
  assertEquals((await handleTermViewAction(ok.deps, me, "term_view_stop", { id: ID, reason: "target_ended" }, null)).status, 200);
});

Deno.test("#8538 網頁來的請求：平台 web 與瀏覽器名稱原樣交給被看的電腦，後台擔保照設備金鑰的判斷", async () => {
  const row = { id: ID, from_node: "web_ab12", from_name: "Chrome（Windows）", from_pub: PUB, from_platform: "web" };
  const { deps, calls } = rig((fn, args) => fn === "asn_device_key_trusted" ? args.p_node === "web_ab12" && args.p_sign_pub === PUB : { requests: [row], active: [] });
  const r = await handleTermViewAction(deps, me, "term_view_pending", {}, null);
  assertEquals(r.body.requests, [{ ...row, from_signed: true }]);
  assertEquals(calls[1], { fn: "asn_device_key_trusted", args: { p_asker: me.id, p_node: "web_ab12", p_sign_pub: PUB } });
});
