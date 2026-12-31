//! 驅動拿到的政策把手：要人授權時問人、事後檢查工具步驟有沒有被允許。
use super::*;

/// 驅動拿到的政策把手（要 await 授權，所以握著 Arc<Worker>）
pub(super) struct WorkerGuard(pub(super) Arc<Worker>);

impl Guard for WorkerGuard {
    fn ask_permission(&self, info: Req) -> BoxFut<'static, bool> {
        let me = self.0.clone();
        Box::pin(async move {
            let job = me.st.lock().unwrap().whose();
            let (mut verdict, reason) = decide(&me.cfg_now().permissions, &info, &me.i.cfg.cwd);
            if info.category != "read" && info.category != "internal" && me.st.lock().unwrap().turn_grant.contains(PLAN_REFUSED) {
                verdict = Verdict::Deny;
            }
            if verdict == Verdict::Ask && me.st.lock().unwrap().turn_grant.contains(&info.category) {
                verdict = Verdict::Allow;
            }
            if verdict == Verdict::Ask {
                verdict = me.ask_human(job.as_ref(), &info.category, &info.summary, "").await;
            }
            me.log(format!("權限請求 {} → {}（{reason}）", info.summary, verdict.name()));
            verdict == Verdict::Allow
        })
    }
    fn aside(&self, a: crate::bridge::engines::acp_aside::Aside) {
        self.0.aside(a);
    }
    fn ask_plan(&self, plan: String) -> BoxFut<'static, bool> {
        let me = self.0.clone();
        Box::pin(async move {
            let (job, granted) = {
                let s = me.st.lock().unwrap();
                (s.whose(), s.turn_grant.contains(PLAN))
            };
            let ok = granted || me.ask_human(job.as_ref(), PLAN, PLAN_SUMMARY, &plan_detail(&plan)).await == Verdict::Allow;
            if !ok {
                me.st.lock().unwrap().turn_grant.insert(PLAN_REFUSED.into());
            } else {
                me.st.lock().unwrap().turn_grant.remove(PLAN_REFUSED);
            }
            me.log(format!("計畫核准 → {ok}"));
            ok
        })
    }
    fn check_tool(&self, info: &Req, state: &str, full_access: bool, brain: Option<&std::path::Path>) -> Result<(), String> {
        let me = &self.0;
        let c = info.category.as_str();
        let cfg = &me.cfg_now();
        // 不是讀取、寫入的工具（執行、網路、沒登記的）：參數裡抽得到路徑就照讀取判定，命中整輪中止
        if c != "read" && c != "write" && !info.scan_paths.is_empty() {
            if let Some(roots) = &cfg.permissions.sensitive {
                if let Some((v, why)) = paths_block_reason(roots, &info.scan_paths, info.read_tool, &cfg.cwd) {
                    if v == ReadVerdict::Unresolvable {
                        me.log(format!("讀取判定：工具 {} 路徑無法解析，偏向擋", info.tool));
                    }
                    return Err(format!("{}不被允許：{why}", category_label("read")));
                }
            }
        }
        if c == "internal" {
            return Ok(());
        }
        if c == "read" {
            // 讀取不看白名單資料夾，只擋敏感位置；agy 是事後才看到步驟，命中就整輪中止、不重導（D5）
            let Some(roots) = &cfg.permissions.sensitive else { return Ok(()) };
            if info.paths.is_empty() {
                me.log(format!("警告：{}（工具 {}，欄位：{}）", NO_READ_PATH_NOTE, info.tool, info.param_keys.join("、")));
                return Ok(());
            }
            return match read_block_reason(roots, info, &cfg.cwd) {
                None => Ok(()),
                Some((v, why)) => {
                    if v == ReadVerdict::Unresolvable {
                        me.log(format!("讀取判定：工具 {} 路徑無法解析，偏向擋", info.tool));
                    }
                    Err(format!("{}不被允許：{why}", category_label(c)))
                }
            };
        }
        if c == "execute" {
            // 沒加放行旗標時，指令照樣會啟動（實測）：讀取在受限環境裡被擋，是 agy 的沙箱還是本機設定未確定，所以不能靠 agy 自己拒絕。
            // 若有指令真的執行成功了而政策不是 allow，那是 agy 行為變了 → 中止
            let granted = cfg.permissions.rule("execute") == Verdict::Allow || me.st.lock().unwrap().turn_grant.contains("execute") || full_access;
            return if state == "DONE" && !granted { Err("指令被執行了，但這位背景夥伴不允許執行指令".into()) } else { Ok(()) };
        }
        if c == "write" && brain.is_some_and(|b| crate::bridge::engines::acp_policy::agy_internal_write(&info.paths, b, &cfg.cwd, cfg.permissions.sensitive.as_deref())) {
            return Err(format!("{}不被允許：這是 agy 自己存記錄的資料夾", category_label(c)));
        }
        let (v, reason) = if c == "write" && brain.is_some_and(|b| inside_agy_conv_dir(&info.paths, b, &cfg.cwd)) {
            let v = cfg.permissions.rule("write");
            (v, format!("寫入 agy 自己的對話資料夾，寫入的政策是 {}", v.name()))
        } else {
            decide(&cfg.permissions, info, &cfg.cwd)
        };
        if v == Verdict::Allow || (v == Verdict::Ask && me.st.lock().unwrap().turn_grant.contains(c)) {
            return Ok(());
        }
        Err(format!("{}不被允許：{reason}", category_label(c)))
    }
}

pub const PLAN: &str = "plan";
pub const PLAN_SUMMARY: &str = "照計畫動手";
const PLAN_REFUSED: &str = "plan-refused";
const PLAN_MAX: usize = 1500;

fn plan_detail(plan: &str) -> String {
    if plan.is_empty() {
        return "（計畫是空的）".to_string();
    }
    let plan = redact(plan);
    let (shown, all) = (crate::text_clip::clip_chars(&plan, PLAN_MAX), plan.chars().count());
    if all <= PLAN_MAX {
        return format!("\n{shown}");
    }
    format!("\n{shown}\n（計畫共 {all} 字，這裡只到第 {PLAN_MAX} 字。想看完整的再決定，先拒絕，再請它把計畫分成幾段）")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 計畫先遮再截_換行照留() {
        assert_eq!(plan_detail("一、先寫檔\n二、再看一次"), "\n一、先寫檔\n二、再看一次");
        let key = format!("sk-{}", "a1b2c3".repeat(5));
        let shown = plan_detail(&format!("{} {key}", "字".repeat(PLAN_MAX - 14)));
        assert!(shown.ends_with("字 ［已遮蔽］") && !shown.contains("sk-"), "截斷點落在金鑰中間也要遮完整：{shown}");
    }

    #[test]
    fn 計畫被截短就說清楚_剛好放得下不多一句() {
        let full = "字".repeat(PLAN_MAX);
        assert_eq!(plan_detail(&full), format!("\n{full}"));
        let shown = plan_detail(&format!("{full}丙"));
        assert!(shown.starts_with(&format!("\n{}", "字".repeat(PLAN_MAX - 1))) && !shown.contains('丙'), "{shown}");
        assert!(shown.contains("計畫共 1501 字，這裡只到第 1500 字"), "{shown}");
    }
}
