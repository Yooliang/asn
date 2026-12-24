import { assert, assertEquals } from "jsr:@std/assert@1";
import { WEB_ACTION_LEVELS, type WebActionLevel } from "./web_session.ts";

const DOC = Deno.readTextFileSync(new URL("../../../docs/AUTH.md", import.meta.url)).replace(/\r\n/g, "\n");
const LEVELS: readonly WebActionLevel[] = ["A", "B", "C", "D", "待定"];
const KNOWN = new Map<string, WebActionLevel>(LEVELS.flatMap((lv) => WEB_ACTION_LEVELS[lv].map((a) => [a, lv] as [string, WebActionLevel])));

type Claim = { action: string; level: WebActionLevel; where: string };

function sectionOf(doc: string): string {
  const start = doc.indexOf("### 主控動作四級");
  assert(start >= 0, "找不到「主控動作四級」一節");
  const rest = doc.slice(start);
  const end = rest.slice(4).search(/^##{1,2} /m);
  return end < 0 ? rest : rest.slice(0, end + 4);
}

const levelOf = (cell: string): WebActionLevel | null => {
  const head = cell.trim().split(/\s/)[0];
  return (LEVELS as readonly string[]).includes(head) ? head as WebActionLevel : null;
};

const WILD = /`(\*[a-z0-9_]+|[a-z][a-z0-9_]*\*?)`/g;
const matchesOf = (t: string): string[] => {
  if (t.startsWith("*")) return [...KNOWN.keys()].filter((a) => a.endsWith(t.slice(1)));
  if (t.endsWith("*")) return [...KNOWN.keys()].filter((a) => a.startsWith(t.slice(0, -1)));
  return KNOWN.has(t) ? [t] : [];
};

function namesIn(text: string, where: string, problems: string[]): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(WILD)) {
    const hits = matchesOf(m[1]);
    if (!hits.length) problems.push(`${m[1]} 對不到 WEB_ACTION_LEVELS 裡任何動作：${where}`);
    out.push(...hits);
  }
  return out;
}

function claimsOf(doc: string): { claims: Claim[]; problems: string[] } {
  const claims: Claim[] = [];
  const problems: string[] = [];
  const lines = sectionOf(doc).split("\n");
  let header: string[] | null = null;
  let defaultD = 0;
  for (const line of lines) {
    if (!line.startsWith("|")) {
      header = null;
      const d = /^- 母單沒點名、依預設歸 D 的動作：(.*)$/.exec(line);
      if (d) for (const a of namesIn(d[1], "依預設歸 D 那一條", problems)) { defaultD++; claims.push({ action: a, level: "D", where: "依預設歸 D 那一條" }); }
      continue;
    }
    const cells = line.slice(1, line.endsWith("|") ? -1 : undefined).split("|").map((c) => c.trim());
    if (!header) { header = cells; continue; }
    if (cells.every((c) => /^-+$/.test(c))) continue;
    const at = header.findIndex((h) => h === "級" || h === "目前級別");
    if (at < 0) { problems.push(`表頭沒有「級」欄：${header.join(" | ")}`); continue; }
    const level = levelOf(cells[at] ?? "");
    const text = cells.filter((_, i) => i !== at).join(" ");
    const names = namesIn(text, line.slice(0, 60), problems);
    if (!names.length) continue;
    if (!level) { problems.push(`這一列有動作，級別卻不是 A、B、C、D、待定其中一個：${line.slice(0, 60)}`); continue; }
    for (const a of names) claims.push({ action: a, level, where: line.slice(0, 40) });
  }
  if (defaultD < 10) problems.push(`「母單沒點名、依預設歸 D 的動作」那一條只讀到 ${defaultD} 個動作，那一條可能改了寫法`);
  return { claims, problems };
}

function mismatchesOf(doc: string): string[] {
  const { claims, problems } = claimsOf(doc);
  const out = [...problems];
  const seen = new Map<string, Set<WebActionLevel>>();
  for (const c of claims) {
    const s = seen.get(c.action) ?? new Set();
    s.add(c.level);
    seen.set(c.action, s);
    if (KNOWN.get(c.action) !== c.level) out.push(`${c.action} 文件寫 ${c.level}，WEB_ACTION_LEVELS 是 ${KNOWN.get(c.action)}（${c.where}）`);
  }
  for (const [a, s] of seen) if (s.size > 1) out.push(`${a} 在文件裡有 ${[...s].join("、")} 兩種以上的級別`);
  return out;
}

Deno.test("#6875 AUTH.md 主控動作四級：每一列寫的級別都跟 WEB_ACTION_LEVELS 一致，同一個動作只有一種級別", () => {
  const { claims } = claimsOf(DOC);
  assert(claims.length >= 80, `只讀到 ${claims.length} 筆，表格可能沒讀到`);
  for (const lv of LEVELS) assert(claims.some((c) => c.level === lv), `${lv} 一筆都沒讀到`);
  assertEquals(mismatchesOf(DOC), []);
});

Deno.test("#6875 還原驗證：改錯一列的級別、同一個動作寫兩種級別、萬用字元對不到動作，都會紅", () => {
  const row = DOC.split("\n").find((l) => l.startsWith("| `device_code_peek` | A |"));
  assert(row);
  assert(mismatchesOf(DOC.replace(row, row.replace("| A |", "| B |"))).some((p) => p.startsWith("device_code_peek 文件寫 B")));
  const extra = "| `device_code_approve` | B | 第 5 項 |";
  const pend = DOC.split("\n").find((l) => l.startsWith("| `set_name`、"));
  assert(pend);
  const both = mismatchesOf(DOC.replace(pend, `${pend}\n${extra}`));
  assert(both.some((p) => p.startsWith("device_code_approve 文件寫 B")), both.join("\n"));
  assert(both.some((p) => p.startsWith("device_code_approve 在文件裡有")), both.join("\n"));
  const guest = "| 訪客動作（換證、`guest_*`） | D | 訪客走自己的路線 |";
  assert(mismatchesOf(DOC.replace(row, `${row}\n${guest}`)).some((p) => p.startsWith("guest_* 對不到")));
});

Deno.test("#6875 還原驗證：動作名打錯、依預設歸 D 那一條讀不到、表頭換字，都會紅", () => {
  const row = DOC.split("\n").find((l) => l.startsWith("| `device_code_peek` | A |"));
  assert(row);
  assert(mismatchesOf(DOC.replace(row, row.replace("`device_code_peek`", "`device_code_peak`"))).some((p) => p.startsWith("device_code_peak 對不到")));
  const d = DOC.split("\n").find((l) => l.startsWith("- 母單沒點名、依預設歸 D 的動作："));
  assert(d);
  assert(mismatchesOf(DOC.replace(d, d.replace("依預設", "照預設"))).some((p) => p.includes("依預設歸 D 的動作」那一條只讀到 0 個")));
  assert(mismatchesOf(DOC.replace(d, d.replace("`account_flags`", "`inbox_peek`"))).some((p) => p.startsWith("inbox_peek 文件寫 D")));
  assert(mismatchesOf(DOC.replace("| 動作 | 目前級別 |", "| 動作 | 現在的級別 |")).some((p) => p.startsWith("表頭沒有「級」欄")));
  assert(mismatchesOf(DOC.replace("`*_notice`", "`*_noticee`")).some((p) => p.startsWith("*_noticee 對不到")));
});
