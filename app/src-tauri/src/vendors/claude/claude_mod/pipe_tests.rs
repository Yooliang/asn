//! #3232：`claude` 指令已經結束，輸出管線卻被它留下的背景程序握著時：
//! ① 不能讓檢查永遠不回（開機後 5 秒的背景檢查、引導頁「連接你的 AI 工具」都經 `RealRunner::run` 這一個點）；
//! ② 輸出被截斷時，不能把「沒讀到」當成「沒有」——`plugin list` 少了 asn@asn 會被當成使用者自己解除安裝。
//! 假的 `claude` 用既有的 `script`（Windows 是 .cmd、其他系統是 sh），背景程序睡 8 秒、握著繼承來的輸出管線。
use super::tests::{dirs, marker, script, test_env};
use super::*;
use std::cell::RefCell;

/// 結束碼 0、印一行，同時留下一個握著輸出管線的背景程序（睡 8 秒）
fn holder_claude(dir: &Path) -> PathBuf {
    script(dir, "start /b ping -n 9 127.0.0.1\r\necho FAKE-CLAUDE-OK\r\nexit /b 0", "sleep 8 &\necho FAKE-CLAUDE-OK\nexit 0")
}

fn bin_dir(root: &Path) -> PathBuf {
    let b = root.join("bin");
    std::fs::create_dir_all(&b).unwrap();
    b
}

#[test]
fn 真子程序_指令結束後管線被背景程序握著_不無限等_拿到輸出並標示截斷() {
    let (t, _m, _d) = dirs();
    let claude = holder_claude(&bin_dir(t.path()));
    let runner = RealRunner { env: test_env(&[]), timeout: Duration::from_secs(30) };
    let t0 = Instant::now();
    let r = runner.run(&claude, &["plugin", "list"]).unwrap();
    // 背景程序睡 8 秒；只多等 PIPE_DRAIN（1 秒）。舊寫法 join 讀管線的執行緒，要卡到背景程序結束才回
    assert!(t0.elapsed() < Duration::from_secs(6), "不能等背景程序：{:?}", t0.elapsed());
    assert_eq!(r.code, Some(0), "指令自己已經結束，結束碼可信");
    assert!(r.stdout.contains("FAKE-CLAUDE-OK"), "已經讀到的輸出要拿到：{:?}", r.stdout);
    assert!(r.truncated, "管線還被握著，輸出不能當成完整的");
}

#[test]
fn 真子程序_正常結束管線都關了_輸出完整_不標示截斷() {
    let (t, _m, _d) = dirs();
    let claude = script(&bin_dir(t.path()), "echo FAKE-CLAUDE-OK\r\nexit /b 0", "echo FAKE-CLAUDE-OK\nexit 0");
    let runner = RealRunner { env: test_env(&[]), timeout: Duration::from_secs(30) };
    let r = runner.run(&claude, &["plugin", "list"]).unwrap();
    assert_eq!(r.code, Some(0));
    assert!(r.stdout.contains("FAKE-CLAUDE-OK"));
    assert!(!r.truncated, "正常結束不能誤標成截斷");
}

/// 依序回預先排好的結果的假 Runner
struct Seq {
    replies: RefCell<Vec<RunOut>>,
    calls: RefCell<Vec<String>>,
}
impl Seq {
    fn new(replies: Vec<RunOut>) -> Seq {
        Seq { replies: RefCell::new(replies.into_iter().rev().collect()), calls: RefCell::new(vec![]) }
    }
}
impl Runner for Seq {
    fn run(&self, _c: &Path, args: &[&str]) -> Result<RunOut, String> {
        self.calls.borrow_mut().push(args.join(" "));
        Ok(self.replies.borrow_mut().pop().expect("排好的回覆不夠"))
    }
}
fn out(stdout: &str, truncated: bool) -> RunOut {
    RunOut { code: Some(0), stdout: stdout.into(), stderr: String::new(), truncated }
}
/// 被截斷的 plugin list：只讀到前半，asn@asn 在後面、沒讀到
const CUT: &str = r#"[{"id":"other@x","enabled":true,"scope":"user"},{"id":"as"#;

#[test]
fn 查已安裝外掛_兩種寫法都被截斷_回錯_不當成沒裝() {
    let r = Seq::new(vec![out(CUT, true), out(CUT, true)]);
    let e = list_asn(&r, Path::new("claude")).unwrap_err();
    assert!(e.contains("不完整"), "{e}");
    assert_eq!(r.calls.borrow().len(), 2, "第一種寫法不完整，要再試另一種");
}

#[test]
fn 查已安裝外掛_第一種被截斷_第二種完整_用第二種() {
    let full = r#"[{"id":"asn@asn","enabled":true,"scope":"project","version":"1.0.0"}]"#;
    let r = Seq::new(vec![out(CUT, true), out(full, false)]);
    let l = list_asn(&r, Path::new("claude")).unwrap().expect("完整的那份有裝");
    assert_eq!(l.scope, "project");
    assert_eq!(*r.calls.borrow(), vec!["plugin list --json".to_string(), "plugin list".to_string()]);
}

#[test]
fn 版本變了_查已安裝外掛的輸出被截斷_不當成使用者已解除安裝_不動標記_回更新失敗() {
    let (_t, m, d) = dirs();
    let old = serde_json::json!({ "installedVersion": "1.0.0", "installedAt": 1, "dir": m.to_string_lossy() });
    std::fs::write(d.join(MARKER_FILE), old.to_string()).unwrap();
    let r = Seq::new(vec![out(CUT, true), out(CUT, true)]);
    let o = install_with(&r, Path::new("claude"), &m, &d, 9, (false, false));
    // 舊寫法：截斷的輸出找不到 asn@asn → 當成使用者自己解除安裝 → 寫標記、回 Uninstalled，之後再也不更新外掛
    assert!(matches!(o, Outcome::UpdateFailed(_)), "{o:?}");
    assert_eq!(marker(&d).unwrap()["installedVersion"], "1.0.0", "標記不能動：下次啟動才會再試");
    assert_eq!(r.calls.borrow().len(), 2, "不能往下做 marketplace／update／install");
}

#[test]
fn 守門_讀管線一律走共用的_childpipes_不再自己開執行緒或_join() {
    let src = include_str!("../claude_mod.rs");
    let body = &crate::settings::src_scan::prod_source(src);
    assert!(body.contains("ChildPipes::start"), "讀管線要用 launch/child_pipes.rs 那一份");
    for bad in ["thread::spawn(", ".join()"] {
        assert!(!body.contains(bad), "claude_mod.rs 不能再自己{bad}讀管線：結束後被孫程序握著的管線會讓它永遠不回（#3232）");
    }
}
