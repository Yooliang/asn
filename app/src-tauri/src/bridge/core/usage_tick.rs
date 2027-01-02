use super::*;

impl Core {
    pub(super) fn usage_tick(&self, now: u64) {
        // 自動回信模式的橋沒有夥伴視窗要管
        if self.cfg.respond.is_some() {
            return;
        }
        let Some(dir) = self.cfg.data_dir.clone() else { return };
        // 名單上一個視窗都沒有也要呼叫：最後一個視窗關掉後，記錄與掃描器快取要靠這一輪清掉
        crate::bridge::usage_totals::tick(dir, usage_targets(&self.reportable_windows()), now);
    }

    pub(super) fn usage_report_rows(&mut self, now: u64) -> Vec<serde_json::Value> {
        let Some(dir) = self.cfg.data_dir.clone() else { return Vec::new() };
        let generation = crate::bridge::usage_totals::published_gen(&dir);
        if !usage_send_due(generation, self.usage_sent_gen, now, self.usage_sent_at) {
            return Vec::new();
        }
        self.usage_sent_gen = generation;
        self.usage_sent_at = now;
        let windows = self.reportable_windows();
        let live: Vec<String> = usage_targets(&windows).into_iter().map(|t| t.1).collect();
        let live_rows = crate::bridge::usage_totals::published_rows(&dir, now).into_iter().filter(|r| live.iter().any(|s| *s == r.session_id)).collect();
        let all: Vec<serde_json::Value> = crate::bridge::usage_totals::rows_with_custom(live_rows, crate::bridge::usage_totals::custom_of).into_iter().filter_map(|r| serde_json::to_value(r).ok()).collect();
        let (rows, no_handoff) = split_no_handoff(all, &no_handoff_sids(&windows));
        let mut out = with_compact_limit(rows, self.compact_limit());
        out.extend(no_handoff);
        crate::bridge::usage_totals::pi::with_login(out)
    }

    fn compact_limit(&self) -> Option<u32> {
        let (off, n) = match self.cfg.data_dir.as_ref().map(|d| crate::bridge::read_settings(d)) {
            Some(s) => (s.compact_handoff_off, s.compact_handoff_n),
            None => (false, crate::bridge::compact::N_DEFAULT),
        };
        compact_limit_of(off, n)
    }
}

/// 設定 → 要帶的次數：沒開自動交接（`compact_handoff_off` 為真）是 None，不是 0
fn compact_limit_of(handoff_off: bool, n: u32) -> Option<u32> {
    (!handoff_off).then_some(n)
}

/// 每一列用量多帶 `compact_limit`＝自動交接設的次數（#2728）：手機與別台電腦上的夥伴，畫面要靠後台帶來的這個數字才知道「到了自動交接的輪沒有」。
/// `limit` 是 None（沒開自動交接）就一列都不加這個欄位——不是帶 0，後台與畫面把「沒帶」當沒有；有值就夾進設定頁的範圍（`compact::clamp_n`，2～10）再帶，
/// 送出去的一定在範圍內。列不是物件（理論上不會有）原樣放過、不 panic。原有欄位一個都不動。純函式，不碰檔案
fn with_compact_limit(rows: Vec<serde_json::Value>, limit: Option<u32>) -> Vec<serde_json::Value> {
    let Some(n) = limit else { return rows };
    let n = crate::bridge::compact::clamp_n(Some(i64::from(n)));
    rows.into_iter()
        .map(|mut row| {
            if let Some(obj) = row.as_object_mut() {
                if obj.get("compact_none") != Some(&serde_json::Value::Bool(true)) {
                    obj.insert("compact_limit".to_string(), serde_json::json!(n));
                }
            }
            row
        })
        .collect()
}

/// 距上次帶出多久就再帶一次（毫秒）：比巡檢間隔（30 秒）稍短，後台的「資料太舊」判斷不會被節流拉長
pub(crate) const USAGE_SEND_EVERY_MS: u64 = 55_000;

/// 這次夥伴同步要不要帶用量：巡檢有新一輪（版本不同）、或距上次帶出已滿間隔
pub(crate) fn usage_send_due(generation: u64, sent_generation: u64, now: u64, sent_at: u64) -> bool {
    generation != sent_generation || now.saturating_sub(sent_at) >= USAGE_SEND_EVERY_MS
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Patrol {
    Yes,
    IfCounted,
    NoTotalsSource,
}

struct UsageVendor {
    engine: &'static str,
    patrol: Patrol,
    handoff: bool,
}

const USAGE_VENDORS: &[UsageVendor] = &[
    UsageVendor { engine: "claude", patrol: Patrol::Yes, handoff: true },
    UsageVendor { engine: "codex", patrol: Patrol::Yes, handoff: false },
    UsageVendor { engine: "pi", patrol: Patrol::Yes, handoff: false },
    UsageVendor { engine: "acp", patrol: Patrol::IfCounted, handoff: false },
    UsageVendor { engine: "service", patrol: Patrol::NoTotalsSource, handoff: false },
    UsageVendor { engine: "aegis", patrol: Patrol::NoTotalsSource, handoff: false },
    UsageVendor { engine: "agy", patrol: Patrol::NoTotalsSource, handoff: false },
];

fn patrolled_vendor(w: &roster::Window, told: impl Fn(&str) -> bool) -> Option<&'static UsageVendor> {
    USAGE_VENDORS.iter().find(|v| v.engine == w.engine).filter(|v| match v.patrol {
        Patrol::Yes => true,
        Patrol::IfCounted => w.session_id.as_deref().is_some_and(|s| crate::bridge::usage_totals::agy::is_counted(s) || told(s)),
        Patrol::NoTotalsSource => false,
    })
}

pub(crate) fn usage_targets(windows: &[roster::Window]) -> Vec<crate::bridge::usage_totals::Target> {
    let told = crate::bridge::usage_totals::acp::totals();
    targets_with(windows, |sid| told.contains_key(sid))
}

fn targets_with(windows: &[roster::Window], told: impl Fn(&str) -> bool) -> Vec<crate::bridge::usage_totals::Target> {
    windows
        .iter()
        .filter(|w| patrolled_vendor(w, &told).is_some())
        .filter_map(|w| {
            let sid = w.session_id.clone().filter(|s| roster::valid_sid(s))?;
            Some((w.partner_id.clone()?, sid.clone(), crate::bridge::compact::count_of(&sid)))
        })
        .collect()
}

fn no_handoff_sids(windows: &[roster::Window]) -> Vec<String> {
    let told = crate::bridge::usage_totals::acp::totals();
    no_handoff_with(windows, |sid| told.contains_key(sid))
}

fn no_handoff_with(windows: &[roster::Window], told: impl Fn(&str) -> bool) -> Vec<String> {
    windows.iter().filter(|w| patrolled_vendor(w, &told).is_some_and(|v| !v.handoff)).filter_map(|w| w.session_id.clone()).collect()
}

fn split_no_handoff(rows: Vec<serde_json::Value>, no_handoff: &[String]) -> (Vec<serde_json::Value>, Vec<serde_json::Value>) {
    rows.into_iter().partition(|r| !r.get("session_id").and_then(|v| v.as_str()).is_some_and(|s| no_handoff.iter().any(|c| c == s)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(title: &str, sid: Option<&str>, pid: Option<&str>) -> roster::Window {
        let mut w = roster::Window::claude(title, None, "/x", 1, 0, sid.map(str::to_string));
        w.partner_id = pid.map(|p| p.parse().unwrap());
        w
    }

    #[test]
    fn 只巡檢有代號且對話編號合格的_claude_codex_與_pi_視窗() {
        let ok = "p_0123456789abcdef0123";
        let mut codex = win("丙", Some("019b2c3d-0000-7000-8000-00000000000c"), Some(ok));
        codex.engine = "codex".into();
        let mut acp = win("丁", Some("sess-dddd"), Some(ok));
        acp.engine = "acp".into();
        let mut pi = win("戊", Some("sess-pppp"), Some(ok));
        pi.engine = "pi".into();
        let ws = vec![win("甲", Some("sess-aaaa"), Some(ok)), win("沒代號", Some("sess-bbbb"), None), win("沒對話", None, Some(ok)), win("壞編號", Some("a/b"), Some(ok)), codex, acp, pi];
        let t = usage_targets(&ws);
        let got: Vec<(&str, Option<u32>)> = t.iter().map(|x| (x.1.as_str(), x.2)).collect();
        assert_eq!(got, vec![("sess-aaaa", None), ("019b2c3d-0000-7000-8000-00000000000c", None), ("sess-pppp", None)]);
        assert!(t.iter().all(|x| x.0.to_string() == ok));
        assert_eq!(no_handoff_sids(&ws), vec!["019b2c3d-0000-7000-8000-00000000000c".to_string(), "sess-pppp".to_string()], "自動交接只管 Claude：Codex 與 pi 的列不帶次數");
        assert_eq!(no_handoff_with(&ws, |sid| sid == "sess-dddd"), vec!["019b2c3d-0000-7000-8000-00000000000c".to_string(), "sess-dddd".to_string(), "sess-pppp".to_string()], "有累積用量的背景工作者也不帶次數（#7808）");
        let told: Vec<String> = targets_with(&ws, |sid| sid == "sess-dddd").into_iter().map(|t| t.1).collect();
        assert_eq!(told, vec!["sess-aaaa", "019b2c3d-0000-7000-8000-00000000000c", "sess-dddd", "sess-pppp"], "背景工作者有累積用量的才巡（#7808）");
    }

    #[test]
    fn codex_的用量列不帶自動交接次數_claude_照帶() {
        let codex = "019b2c3d-0000-7000-8000-00000000000c".to_string();
        let (rows, other) = split_no_handoff(vec![row("sess-aaaa"), row(&codex), serde_json::json!(7)], &[codex.clone()]);
        let mut out = with_compact_limit(rows, Some(4));
        out.extend(other);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0]["compact_limit"], serde_json::json!(4));
        assert_eq!(out[1], serde_json::json!(7));
        assert_eq!(out[2]["session_id"], serde_json::json!(codex));
        assert!(out[2].get("compact_limit").is_none(), "自動交接只管 Claude，Codex 列不帶次數");
    }

    #[test]
    fn _6363_逐列跑廠牌表_要巡的才有目標_沒有自動交接的不帶次數() {
        for v in USAGE_VENDORS {
            let mut w = win("甲", Some("sess-row"), Some("p_0123456789abcdef0123"));
            w.engine = v.engine.into();
            let targets: Vec<String> = usage_targets(std::slice::from_ref(&w)).into_iter().map(|t| t.1).collect();
            if v.patrol != Patrol::Yes {
                assert!(targets.is_empty(), "{} 沒有累積來源，或這段對話沒在記，不巡", v.engine);
                continue;
            }
            assert_eq!(targets, vec!["sess-row".to_string()], "{} 要巡", v.engine);
            let (rows, other) = split_no_handoff(vec![row("sess-row")], &no_handoff_sids(&[w]));
            let mut out = with_compact_limit(rows, Some(4));
            out.extend(other);
            assert_eq!(out.len(), 1, "{} 的用量列照樣送出", v.engine);
            assert_eq!(out[0].get("compact_limit").is_some(), v.handoff, "{} 帶不帶自動交接次數要照表", v.engine);
        }
        for engine in ["acp", "service", "aegis"] {
            let mut w = win("乙", Some("sess-row"), Some("p_0123456789abcdef0123"));
            w.engine = engine.into();
            assert!(usage_targets(&[w]).is_empty(), "{engine} 視窗不巡");
        }
    }

    #[test]
    fn _3322_背景_gemini_有在記的對話才巡_同樣走內建通道的別家不巡() {
        let ok = "p_0123456789abcdef0123";
        let acp = |sid: &str| {
            let mut w = win("甲", Some(sid), Some(ok));
            w.engine = "acp".into();
            w
        };
        crate::bridge::usage_totals::agy::know("sess-agy-tick");
        let ws = [acp("sess-agy-tick"), acp("sess-grok-tick")];
        assert_eq!(usage_targets(&ws).into_iter().map(|t| t.1).collect::<Vec<_>>(), vec!["sess-agy-tick".to_string()]);
        assert_eq!(no_handoff_sids(&ws), vec!["sess-agy-tick".to_string()], "不帶自動交接次數");
    }

    #[test]
    fn 節流_新一輪或滿_55_秒才帶() {
        assert!(!usage_send_due(5, 5, 10_000, 0), "同一輪、不到 55 秒：不帶");
        assert!(usage_send_due(6, 5, 10_000, 0), "巡檢換新一輪：帶");
        assert!(usage_send_due(5, 5, USAGE_SEND_EVERY_MS, 0), "滿 55 秒：帶");
        assert!(!usage_send_due(5, 5, USAGE_SEND_EVERY_MS - 1, 0));
    }

    #[test]
    fn 壓縮次數橋還沒數過就是_none_不是_0() {
        let ok = "p_0123456789abcdef0123";
        let t = usage_targets(&[win("甲", Some("sess-never-counted"), Some(ok))]);
        assert_eq!(t[0].2, None);
    }

    /// 接線釘住（行為測試看不到整行被拿掉）：橋每個 tick 要呼叫用量巡檢；巡檢本體要真的排背景工作並公布結果
    #[test]
    fn 守門_tick_接線與巡檢本體() {
        let tick = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/core/tick_ops.rs")).replace("\r\n", "\n");
        assert!(tick.contains("self.usage_tick(now);") && !tick.contains("// self.usage_tick"), "tick 要呼叫 usage_tick");
        let totals = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/usage_totals.rs")).replace("\r\n", "\n");
        let body = totals.split("pub fn tick(").nth(1).unwrap().split("\n}\n").next().unwrap();
        for need in ["spawn_round(", "refresh_all_from(", "publish(&dir, now_ms, rows);", "LAST_MS.store(now_ms"] {
            assert!(body.contains(need), "usage_totals::tick 少了 {need}");
        }
    }

    #[test]
    fn 守門_名單空也要呼叫巡檢_缺壓縮次數的列照帶_2716() {
        use crate::settings::src_scan::{module_source, prod_source_of, strip_comments};
        let src = strip_comments(&prod_source_of("bridge/core/usage_tick.rs", module_source("bridge/core/usage_tick.rs"))).replace("\r\n", "\n");
        let tick = src.split("fn usage_tick(").nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert!(tick.contains("usage_totals::tick(dir, usage_targets(&self.reportable_windows()), now);"), "usage_tick 要把視窗交給巡檢");
        assert!(!tick.contains("is_empty()"), "名單空也要呼叫：最後一個視窗關掉後，記錄與快取靠這一輪清");
        let report = src.split("fn usage_report_rows(").nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert!(!report.contains("compact.is_some()"), "壓縮次數不知道的視窗也要上傳 token");
        assert!(report.contains("usage_totals::pi::with_login(out)"), "pi 用的是訂閱還是金鑰要跟著用量送（#1918）");
    }

    #[test]
    fn 守門_用量巡檢與回報不分有沒有畫面_8605() {
        let read = |rel: &str| crate::settings::src_scan::strip_comments(&std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(rel)).unwrap()).replace("\r\n", "\n");
        let spots = [
            ("lib.rs", "mod usage;"),
            ("bridge/mod.rs", "pub mod usage_totals;"),
            ("bridge/core.rs", "mod usage_tick;"),
            ("bridge/core/tick_ops.rs", "self.usage_tick(now);"),
            ("bridge/core/roster_upload.rs", "let usage = self.usage_report_rows(now);"),
            ("bridge/engines/pi.rs", "fn usage_total("),
            ("bridge/engines/pi.rs", "pub fn usage_totals("),
            ("bridge/engines/pi.rs", "usage_totals::pi::set_totals("),
            ("bridge/engines/pi.rs", "usage_totals::pi::set_logins("),
            ("bridge/engines/codex.rs", "usage_totals::codex::set_rollouts("),
            ("bridge/partner_ops/compact.rs", "usage_totals::publish_custom("),
        ];
        for (rel, needle) in spots {
            let src = read(rel);
            let at = src.find(needle).unwrap_or_else(|| panic!("{rel} 找不到 {needle}"));
            let line_start = src[..at].rfind('\n').map_or(0, |i| i + 1);
            let line_end = src[at..].find('\n').map_or(src.len(), |i| at + i);
            let near: Vec<&str> = src[..line_start].lines().rev().filter(|l| !l.trim().is_empty()).take(2).chain(std::iter::once(&src[line_start..line_end])).collect();
            assert!(near.iter().all(|l| !l.contains("\"gui\"")), "{rel} 的 {needle} 不能只在有畫面的版本編進去：{near:?}");
        }
        assert!(!read("bridge/core/roster_upload.rs").contains("let usage: Vec<serde_json::Value> = Vec::new();"), "夥伴同步的用量不能寫死成空清單");
    }

    fn row(sid: &str) -> serde_json::Value {
        serde_json::to_value(crate::bridge::usage_totals::WindowRow { session_id: sid.into(), new_tokens: 10, output_tokens: 20, cache_read_tokens: 30, sub_tokens: 4, compact: Some(2), age_s: 5, custom_config: None, compact_none: false }).unwrap()
    }

    #[test]
    fn 開自動交接_每一列都帶_compact_limit_原有欄位不動() {
        let rows = vec![row("sess-aaaa"), row("sess-bbbb")];
        let out = with_compact_limit(rows.clone(), Some(4));
        assert_eq!(out.len(), 2);
        for (o, before) in out.iter().zip(rows.iter()) {
            assert_eq!(o["compact_limit"], serde_json::json!(4), "每一列都帶設定的次數");
            let mut rest = o.clone();
            rest.as_object_mut().unwrap().remove("compact_limit");
            assert_eq!(&rest, before, "除了多一個 compact_limit，其他欄位一個都沒動");
        }
        for key in ["session_id", "new_tokens", "output_tokens", "cache_read_tokens", "sub_tokens", "compact", "age_s"] {
            assert!(out[0].get(key).is_some(), "原有欄位 {key} 還在");
        }
        assert_eq!(out[1]["session_id"], serde_json::json!("sess-bbbb"));
        assert_eq!(out[0]["compact"], serde_json::json!(2), "壓縮次數是另一個欄位，不被 compact_limit 蓋掉");
    }

    #[test]
    fn 沒開自動交接_整個欄位不帶_不是帶_0() {
        let rows = vec![row("sess-aaaa"), row("sess-bbbb")];
        assert_eq!(compact_limit_of(true, 5), None, "設定關掉：沒有次數");
        assert_eq!(compact_limit_of(false, 5), Some(5), "設定開著：就是設定的次數");
        let out = with_compact_limit(rows.clone(), compact_limit_of(true, 5));
        assert_eq!(out, rows, "沒開就一個字都不改");
        assert!(out.iter().all(|r| r.get("compact_limit").is_none()), "鍵不存在，連 null 與 0 都不放");
    }

    #[test]
    fn 次數在範圍邊界照帶_範圍外夾進_2到10() {
        use crate::bridge::compact::{N_MAX, N_MIN};
        for (given, want) in [(N_MIN, N_MIN), (N_MAX, N_MAX), (3, 3), (0, N_MIN), (1, N_MIN), (N_MAX + 1, N_MAX), (u32::MAX, N_MAX)] {
            let out = with_compact_limit(vec![row("sess-aaaa")], Some(given));
            assert_eq!(out[0]["compact_limit"], serde_json::json!(want), "給 {given}：送出的要在 2～10 以內");
        }
    }

    #[test]
    fn 列不是物件或沒有列_不_panic_也不亂改() {
        assert!(with_compact_limit(Vec::new(), Some(4)).is_empty(), "沒有列：還是沒有列");
        let odd = vec![serde_json::Value::Null, serde_json::json!(7), serde_json::json!("x"), serde_json::json!([1, 2]), row("sess-aaaa")];
        let out = with_compact_limit(odd.clone(), Some(4));
        assert_eq!(out.len(), odd.len());
        assert_eq!(&out[..4], &odd[..4], "不是物件的列原樣放過");
        assert_eq!(out[4]["compact_limit"], serde_json::json!(4), "旁邊的物件列照帶");
    }

    #[test]
    fn _5083_沒有壓縮可讀的列不帶_compact_limit() {
        let mut none_row = row("sess-codex");
        none_row.as_object_mut().unwrap().insert("compact_none".to_string(), serde_json::json!(true));
        let out = with_compact_limit(vec![row("sess-aaaa"), none_row], Some(4));
        assert_eq!(out[0]["compact_limit"], serde_json::json!(4));
        assert!(out[1].get("compact_limit").is_none(), "沒有自動交接的廠牌不帶次數");
        assert_eq!(out[1]["compact_none"], serde_json::json!(true));
    }

    #[test]
    fn 守門_用量列帶_compact_limit() {
        let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/core/usage_tick.rs")).replace("\r\n", "\n");
        let body = src.split("fn usage_report_rows(").nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert!(body.contains("with_compact_limit(rows, self.compact_limit())"), "usage_report_rows 要把設定的自動交接次數帶進每一列");
        assert!(body.contains("split_no_handoff(all, &no_handoff_sids(&windows))") && body.contains("out.extend(no_handoff);"), "沒有自動交接的列分開、不帶自動交接次數，但照樣送出");
        assert!(!src.contains("split_codex"), "分列的是沒有自動交接的列（照 USAGE_VENDORS 表，不只 Codex），共用檔不留廠牌名 split_codex");
        assert!(src.contains(r#"obj.insert("compact_limit".to_string(), serde_json::json!(n))"#), "欄位名要是 compact_limit（後台 asn_relay_partner_usage_put 收的名字）");
        assert!(src.contains("(!handoff_off).then_some(n)"), "沒開自動交接要不帶，不能改成帶 0");
    }
}
