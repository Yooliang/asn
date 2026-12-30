import { assert, assertEquals } from "jsr:@std/assert@1";
import { ACCOUNT_ACTIONS, type AccountDeps, handleAccountAction } from "./account.ts";
import table from "./action_retry.json" with { type: "json" };
import { canResend, RETRY_KEY_OF, RETRY_SAFE_ACTIONS, RETRY_UNLESS, retryRuleOf } from "./action_retry.ts";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS, WEB_READ_ONLY_FIELDS } from "./web_session.ts";

const registered = [...WEB_ALLOWED_ACTIONS, ...WEB_DENIED_ACTIONS];

Deno.test("#6205 清單裡的動作都是後台登記過的，一個動作只在一類、不重複", () => {
  const listed = [...table.safe, ...Object.keys(table.keyed)];
  assertEquals(listed.filter((a, i) => listed.indexOf(a) !== i), []);
  assertEquals(listed.filter((a) => !registered.includes(a)), []);
});

Deno.test("#6205 每個登記過的動作都有一類；沒列進清單的是不重送；沒登記的動作沒有類別、也不准重送", () => {
  for (const a of registered) {
    const want = RETRY_SAFE_ACTIONS.has(a) ? "可重送" : a in RETRY_KEY_OF ? "帶鍵才可重送" : "不重送";
    assertEquals(retryRuleOf(a), want, a);
  }
  assertEquals(retryRuleOf("brand_new_action"), null);
  assertEquals(canResend("brand_new_action", { client_id: "x" }), false);
  assertEquals(retryRuleOf("toString"), null);
});

Deno.test("#6205 能不能重送：讀取可以；帶鍵的要真的帶了鍵；其餘一律不行", () => {
  assert(canResend("list", null));
  assertEquals(canResend("send", { client_id: "0f8fad5b-d9cb-469f-a165-70867728950e" }), true);
  for (const body of [null, undefined, {}, { client_id: "" }, { client_id: null }, { client_id: true }, { since: 0 }]) assertEquals(canResend("send", body), false);
  assertEquals(canResend("room_read", { since: 0 }), true);
  assertEquals(canResend("room_read", { since: "0" }), true);
  for (const since of [undefined, null, "", "abc", " 0", "1.5", "1".repeat(16), -1, 1.5, true]) assertEquals(canResend("room_read", { room: "r", since }), false, `since=${since}`);
  for (const a of ["set_name", "roster", "asn_presence", "launch", "partner_op", "term_req_take", "acct_list", "tts", "register", "leave"]) assertEquals(canResend(a, { client_id: "x" }), false, a);
});

Deno.test("#8822 補漏本身可以重送；同一次帶了在線回報或名單沒變就不行，晚到的那次會把已關的說成在線", () => {
  for (const body of [null, {}, { marks: {} }, { marks: {}, presence: null, roster_names: null }]) assertEquals(canResend("resume", body), true, JSON.stringify(body));
  for (const body of [{ presence: { status: "online" } }, { roster_names: [] }, { marks: {}, roster_names: ["小文"] }]) assertEquals(canResend("resume", body), false, JSON.stringify(body));
});

const HARMLESS_TWICE: Record<string, string[]> = { account_name: ["fill_default"], account_projects: ["have"] };
const deps = {
  verifyJwt: () => Promise.resolve({ id: "11111111-1111-1111-1111-111111111111", email: "a@b.c", name: "擁有者" }),
  rpc: () => Promise.resolve({ data: {}, error: null }),
  sha256Hex: (s: string) => Promise.resolve(s),
} as unknown as AccountDeps;

Deno.test("#8857 帳號層讀寫共用一個動作名：後台從請求裡看的每個欄位，除了連送兩次也無妨的，都要在 unless 清單", async () => {
  const listed = [...RETRY_SAFE_ACTIONS].filter((a) => ACCOUNT_ACTIONS.has(a));
  const onlyReads = ["cloud_node_list", "node_device_key", "node_setup_status", "node_update_status"];
  const shared = listed.filter((a) => !onlyReads.includes(a));
  assertEquals(shared.sort(), ["account_chat_pins", "account_device_prefs", "account_name", "account_notice_prefs", "account_projects", "account_settings"]);
  for (const action of shared) {
    const looked = new Set<string>();
    const body = new Proxy({}, { get: (_, key) => { looked.add(String(key)); return undefined; } });
    assertEquals((await handleAccountAction(deps, action, `Bearer ${"j".repeat(40)}`, null, body)).status, 200, action);
    assertEquals([...looked].sort(), [...RETRY_UNLESS[action], ...(HARMLESS_TWICE[action] ?? [])].sort(), action);
  }
  assertEquals([...RETRY_UNLESS.account_settings].sort(), [...WEB_READ_ONLY_FIELDS.account_settings].sort());
});

Deno.test("#8857 帳號層：沒帶寫入欄位（或帶 null）可以重送；帶了就不行，關成 false、設成 0 也算有帶", () => {
  for (const [action, keys] of Object.entries(RETRY_UNLESS).filter(([a]) => ACCOUNT_ACTIONS.has(a))) {
    for (const body of [null, {}, { fill_default: false }, { have: 3 }, Object.fromEntries(keys.map((k) => [k, null]))]) assertEquals(canResend(action, body), true, `${action} ${JSON.stringify(body)}`);
    for (const key of keys) for (const v of [false, 0, "", {}]) assertEquals(canResend(action, { [key]: v }), false, `${action} ${key}=${JSON.stringify(v)}`);
  }
});
