import { assertEquals } from "jsr:@std/assert@1";
import { CONSENT_VERSION, type GroupDeps, handleGroupAction } from "./groups.ts";

const U = "11111111-1111-1111-1111-111111111111";

function mk() {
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
  };
  return { deps, calls };
}
const create = (deps: GroupDeps, body: Record<string, unknown>) => handleGroupAction(deps, { id: "H" }, "group_invite_create", body);

Deno.test("#6854 額度同意換成 #4398 合併後那段字的版本號", () => {
  assertEquals(CONSENT_VERSION, "4398-v1");
});

Deno.test("#6854 新畫面只送 consent: true、不帶權限：資料庫記到新版本號，群組與一對一都一樣", async () => {
  for (const body of [{ kind: "room", room: "g1", consent: true }, { kind: "conversation", node: "N1", agent: "財務", seed: 5, consent: true }]) {
    const t = mk();
    const r = await create(t.deps, body);
    assertEquals(r.status, 200, JSON.stringify(r.body));
    assertEquals(t.calls.length, 1);
    assertEquals(t.calls[0].fn, "asn_relay_group_invite_create");
    assertEquals([t.calls[0].args.p_perm, t.calls[0].args.p_consent_version], [null, "4398-v1"], body.kind);
  }
});

Deno.test("#6854 沒勾同意的舊用戶端照常建立，但不記任何同意版本", async () => {
  for (const extra of [{}, { consent: false }]) {
    const t = mk();
    assertEquals((await create(t.deps, { kind: "room", room: "g1", ...extra })).status, 200);
    assertEquals(t.calls[0].args.p_consent_version, null, JSON.stringify(extra));
  }
});
