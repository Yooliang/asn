import { assert, assertEquals } from "jsr:@std/assert@1";
import table from "./action_retry.json" with { type: "json" };
import { canResend, RETRY_KEY_OF, RETRY_SAFE_ACTIONS, retryRuleOf } from "./action_retry.ts";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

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
