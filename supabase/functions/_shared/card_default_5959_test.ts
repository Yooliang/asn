import { assert, assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT, CARDS_MAX, EXEC_CARDS_DEFAULT } from "./card_quota.ts";
import { type GroupDeps, handleGroupAction, inviteCaps, myCardDefaults } from "./groups.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS } from "./web_session.ts";

const U = "33333333-3333-3333-3333-333333333333";
function mk(data: unknown = { ask: 4, exec: 0 }, signed: string | null = U) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve({ data, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(signed),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
  } as unknown as GroupDeps;
  return { deps, calls };
}
const setDefault = (deps: GroupDeps, body: unknown) => handleGroupAction(deps, { id: "R3" }, "group_card_default_set", body);

Deno.test("#5959 設預設：本人簽章、帶 0 到上限的整數才打資料庫，帶上限給資料庫再擋一次", async () => {
  const t = mk();
  const r = await setDefault(t.deps, { ask: 4, exec: 0 });
  assertEquals([r.status, r.body], [200, { ask: 4, exec: 0 }]);
  assertEquals(t.calls, [{ fn: "asn_relay_group_card_default_set", args: { p_user: U, p_node: "R3", p_ask: 4, p_exec: 0, p_max: CARDS_MAX } }]);
  assertEquals((await setDefault(mk().deps, { ask: CARDS_MAX, exec: 0 })).status, 200);
});

Deno.test("#5959 設預設：負數、小數、超過上限、字串、少一個都在打資料庫前回 bad_request", async () => {
  for (const body of [{ ask: -1, exec: 0 }, { ask: 1.5, exec: 0 }, { ask: CARDS_MAX + 1, exec: 0 }, { ask: "3", exec: 0 }, { ask: 3 }, { exec: 3 }, null, [3, 3]]) {
    const t = mk();
    const r = await setDefault(t.deps, body);
    assertEquals([r.status, r.body.error], [400, "bad_request"], JSON.stringify(body));
    assertEquals(t.calls.length, 0, JSON.stringify(body));
  }
});

Deno.test("#5959 設預設：沒有本人簽章（只有設備金鑰）401；資料庫說不是本人的設備回 403", async () => {
  const none = mk({ ask: 1, exec: 1 }, null);
  assertEquals((await setDefault(none.deps, { ask: 1, exec: 1 })).status, 401);
  assertEquals(none.calls.length, 0);
  const r = await setDefault(mk({ error: "forbidden" }).deps, { ask: 1, exec: 1 });
  assertEquals([r.status, r.body.error], [403, "forbidden"]);
});

Deno.test("#5959 設預設：網頁路線跟補卡同級（B）", () => {
  assert(WEB_ALLOWED_ACTIONS.has("group_card_default_set"));
  assert(WEB_ACTION_LEVELS.B.includes("group_card_default_set"));
});

Deno.test("#5959 whoami 帶本人的預設：設過回本人的（0 也算），沒設、讀不到或不合法回 10／3", () => {
  const caps = (mine: { ask?: unknown; exec?: unknown } | null) => {
    const c = inviteCaps(null, mine);
    return [c.ask_cards_default, c.exec_cards_default];
  };
  assertEquals(caps({ ask: 4, exec: 0 }), [4, 0]);
  assertEquals(caps({ ask: null, exec: null }), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(caps({ ask: 6, exec: null }), [6, EXEC_CARDS_DEFAULT]);
  assertEquals(caps(null), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(caps({ ask: -1, exec: 1.5 }), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(caps({ ask: CARDS_MAX + 1, exec: "2" }), [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
  assertEquals(inviteCaps(null), inviteCaps(null, null), "舊的呼叫方式照舊");
});

Deno.test("#5959 whoami 讀本人預設：讀到就回；後台還沒有這支、出錯、丟例外或形狀不對，都寫 log 回空（whoami 照常回 10／3）", async () => {
  const lines: unknown[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => lines.push(a[0]);
  try {
    const calls: unknown[] = [];
    assertEquals(await myCardDefaults((fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { ask: 4, exec: 0 }, error: null }); }, "R3"), { ask: 4, exec: 0 });
    assertEquals(calls, [["asn_relay_card_default_get", { p_node: "R3" }]]);
    assertEquals(await myCardDefaults(() => Promise.resolve({ data: null, error: { code: "PGRST202" } }), "R3"), null);
    assertEquals(await myCardDefaults(() => Promise.reject(new Error("斷線")), "R3"), null);
    assertEquals(await myCardDefaults(() => Promise.resolve({ data: "x", error: null }), "R3"), null);
  } finally {
    console.warn = orig;
  }
  assertEquals(lines, ["asn_relay_card_default_get", "asn_relay_card_default_get", "asn_relay_card_default_get"], "形狀不對也寫 log，不靜默");
});
