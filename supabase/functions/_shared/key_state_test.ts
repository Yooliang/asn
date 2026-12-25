import { assertEquals } from "jsr:@std/assert@1";
import { relayCall } from "./relay_entry_testkit.ts";

const refused = async (state: unknown, error: unknown = null) => {
  const calls: unknown[] = [];
  const r = await relayCall({
    rpc: (fn, args) => {
      calls.push([fn, Object.keys(args)]);
      return Promise.resolve({ data: state, error });
    },
    ring: () => Promise.resolve(),
  }, null, "inbox");
  return { status: r.status, body: r.body, calls };
};

Deno.test("金鑰不認：被撤銷的明說，其他的說不認得；舊用戶端看的錯誤碼不變", async () => {
  assertEquals(await refused("revoked"), { status: 401, body: { error: "unauthorized", reason: "revoked" }, calls: [["asn_relay_key_state", ["p_key_hash"]]] });
  assertEquals((await refused("unknown")).body, { error: "unauthorized", reason: "unknown" });
});

Deno.test("金鑰不認：查不到原因時和舊後台一樣只回錯誤碼，不冒充不認得", async () => {
  const r = await refused(null, { message: "boom" });
  assertEquals([r.status, r.body], [401, { error: "unauthorized" }]);
});
