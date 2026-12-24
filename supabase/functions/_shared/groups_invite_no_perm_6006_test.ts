import { assert, assertEquals } from "jsr:@std/assert@1";
import { CONSENT_VERSION, groupErrorText, handleGroupAction, type GroupDeps, inviteCaps, MEMBER_PERM_MAX } from "./groups.ts";
import * as groups from "./groups.ts";

const U = "11111111-1111-1111-1111-111111111111";

function mk(web = false) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: GroupDeps = {
    rpc: (fn, args) => {
      if (fn === "asn_relay_card_default_get") return Promise.resolve({ data: { ask: null, exec: null }, error: null });
      calls.push({ fn, args });
      return Promise.resolve({ data: { id: "5f0c4f0e-1111-4111-8111-111111111111", kind: "room", uses: 1 }, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(U),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
    web,
  };
  return { deps, calls };
}
const create = (deps: GroupDeps, body: Record<string, unknown>) =>
  handleGroupAction(deps, { id: "H" }, "group_invite_create", { kind: "room", room: "g1", ...body });

Deno.test("#6006 送「能做」建立邀請：成功，資料庫那列的權限是空的", async () => {
  for (const web of [false, true]) {
    const t = mk(web);
    const r = await create(t.deps, { perm: "do", consent: true });
    assertEquals(r.status, 200, `web=${web} ${JSON.stringify(r.body)}`);
    assertEquals(t.calls.length, 1);
    assertEquals(t.calls[0].args.p_perm, null);
  }
});

Deno.test("#6006 不勾同意、送「能問」：照樣成功，不回 consent_required，也不記同意", async () => {
  const t = mk();
  const r = await create(t.deps, { perm: "ask" });
  assertEquals(r.status, 200, JSON.stringify(r.body));
  assertEquals(t.calls[0].args.p_perm, null);
  assertEquals(t.calls[0].args.p_consent_version, null);
  const yes = mk();
  await create(yes.deps, { perm: "ask", consent: true });
  assertEquals(yes.calls[0].args.p_consent_version, CONSENT_VERSION);
});

Deno.test("#6006 舊用戶端不送 perm 照舊成功；舊版送的怪值也照收不回錯", async () => {
  const t = mk();
  assertEquals((await create(t.deps, {})).status, 200);
  assertEquals(t.calls[0].args.p_perm, null);
  for (const perm of ["view", "admin", "", 1, true, {}, null]) {
    const x = mk();
    const r = await create(x.deps, { perm });
    assertEquals(r.status, 200, String(perm));
    assertEquals(x.calls[0].args.p_perm, null, String(perm));
  }
});

Deno.test("#6006 權限上限與網頁上限的錯誤碼都拿掉了；whoami 的 perm_max 先照舊帶「只看」", () => {
  assertEquals(groupErrorText("perm_over_max"), "操作失敗");
  assertEquals(groupErrorText("perm_web_denied"), "操作失敗");
  assert(!("memberPermCheck" in groups) && !("MEMBER_PERMS" in groups) && !("WEB_PERM_MAX" in groups));
  assertEquals(MEMBER_PERM_MAX, "view");
  assertEquals(inviteCaps(null).perm_max, "view");
});
