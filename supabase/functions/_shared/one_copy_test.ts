// 已經收成一份的規則不准再抄一份（#2783）。紅燈＝照訊息改用共用的那支，不要把新檔加進放行清單；
// 真的是另一條規則（行為不同）才另外寫，而且寫法要看得出不同。
import { assert, assertEquals } from "jsr:@std/assert@1";

const FUNCS = new URL("../", import.meta.url);

const RULES: Array<{ what: string; pattern: RegExp; only: string[]; use: string }> = [
  { what: "SHA-256 摘要", pattern: /subtle\.digest\(\s*"SHA-256"/, only: ["_shared/signal.ts"], use: "signal.ts 的 sha256Hex" },
  { what: "base64url", pattern: /replace\(\/\\\+\/g|replaceAll\("\+"/, only: ["_shared/signal.ts"], use: "signal.ts 的 b64uBytes／b64uText" },
  { what: "RS256 簽章", pattern: /RSASSA-PKCS1-v1_5/, only: ["_shared/signal.ts"], use: "signal.ts 的 importRs256Key／signRs256" },
  { what: "換權杖的網址", pattern: /oauth2\.googleapis\.com\/token/, only: ["_shared/signal.ts"], use: "signal.ts 的 TOKEN_URL" },
  { what: "JSON 回應", pattern: /new Response\(JSON\.stringify\(/, only: ["_shared/http_json.ts"], use: "http_json.ts 的 json" },
  { what: "控制字元", pattern: /\[\\u0000-\\u001f\\u007f\]/, only: ["_shared/control_chars.ts"], use: "control_chars.ts 的 hasControl／CONTROL_CHARS" },
  { what: "只能一行", pattern: /\\p\{Cc\}\\p\{Zl\}\\p\{Zp\}|\/\\p\{Cc\}\/u/, only: ["_shared/groups.ts"], use: "groups.ts 的 NOT_ONE_LINE" },
  { what: "夥伴編號格式", pattern: /p_\[0-9a-f\]\{20\}/, only: ["_shared/partner_name.ts"], use: "partner_name.ts 的 PARTNER_ID_RE" },
  { what: "百分比取整", pattern: /<= 100 \? Math\.round\(/, only: ["_shared/roster.ts"], use: "roster.ts 的 contextPct" },
  { what: "資料庫沒有這支函式", pattern: /PGRST202/, only: ["_shared/account_me.ts"], use: "account_me.ts 的 rpcMissing" },
  { what: "丟棄原因計數", pattern: /(function|const) reasonCounts\b/, only: ["_shared/read_sync.ts"], use: "read_sync.ts 的 reasonCounts" },
  { what: "節點代號、群組編號格式", pattern: /\[A-Za-z0-9_-\]\{1,32\}/, only: ["_shared/id_format.ts"], use: "id_format.ts 的 NODE_ID_RE／ROOM_ID_RE" },
  { what: "UUID 格式", pattern: /\[0-9a-f\]\{8\}-/, only: ["_shared/id_format.ts"], use: "id_format.ts 的 UUID_RE" },
  // account_switch.ts 那份是另一種形狀（每一筆都要帶帳號編號），不是同一條規則
  { what: "丟棄筆數解析", pattern: /(function|const) dbDropped\b|\?\.dropped_reasons/, only: ["_shared/read_sync.ts", "_shared/account_switch.ts"], use: "read_sync.ts 的 dbDropped" },
  { what: "丟棄名單整理", pattern: /(function|const) droppedNames\b|\{ dropped\?: unknown \}/, only: ["_shared/partners.ts"], use: "partners.ts 的 droppedNames" },
  { what: "選填字串截短", pattern: /typeof \w+ === "string" && \w+ \? \w+\.slice\(0, \w+\) : null/, only: ["relay/index.ts"], use: "relay/index.ts 的 optStr（第二個地方要用時搬到 _shared）" },
];

function* sources(dir: URL, prefix = ""): Generator<[string, string]> {
  for (const e of Deno.readDirSync(dir)) {
    if (e.isDirectory) yield* sources(new URL(`${e.name}/`, dir), `${prefix}${e.name}/`);
    else if (e.name.endsWith(".ts") && !/_test(kit)?\.ts$/.test(e.name)) yield [prefix + e.name, Deno.readTextFileSync(new URL(e.name, dir))];
  }
}
const ALL = [...sources(FUNCS)];

for (const r of RULES) {
  Deno.test(`只有一份：${r.what}`, () => {
    const hits = ALL.filter(([, src]) => r.pattern.test(src)).map(([file]) => file).sort();
    const extra = hits.filter((f) => !r.only.includes(f));
    assertEquals(extra, [], `${r.what}又寫了一份，請改用 ${r.use}`);
    assert(r.only.every((f) => hits.includes(f)), `${r.what}的本體不在 ${r.only.join("、")} 了：搬家要一起改這張表`);
  });
}
