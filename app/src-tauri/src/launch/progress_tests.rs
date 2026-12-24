use super::claude_screen::input::SPINNER_GLYPHS;
use super::progress::*;

const MINUTE: u64 = 60_000;
const T0: u64 = 1_800_000_000_000;
const REAL_BUSY_ROW: &str = "✻ Mustering…";
const COUNTDOWN_HEAD: &str = " Claude Code will automatically block this request in ";
const COUNTDOWN_TAIL: &str = ", to avoid holding up an unattended session";
const PROCEED: &str = " Do you want to proceed?";

fn real(fixture_file: &str) -> String {
    let path = format!("{}/tests/fixtures/term-screens/{fixture_file}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("讀不到樣本 {path}：{e}")).replace("\r\n", "\n")
}

fn running() -> String {
    let text = real("claude-running.txt");
    assert!(text.contains(REAL_BUSY_ROW), "真樣本要有忙碌列「{REAL_BUSY_ROW}」");
    text
}

fn later_frame_from_real(busy_row: &str) -> String {
    running().replacen(REAL_BUSY_ROW, busy_row, 1)
}

fn with_countdown(clock: &str) -> String {
    let text = real("claude-permission-bash.txt");
    assert!(text.contains(PROCEED), "真樣本要有確認框問句");
    text.replacen(PROCEED, &format!("{COUNTDOWN_HEAD}{clock}{COUNTDOWN_TAIL}\n{PROCEED}"), 1)
}

fn walk(frames: &[(u64, ScreenRead<'_>)]) -> (Progress, Option<ScreenMark>) {
    let mut mark: Option<ScreenMark> = None;
    let mut last = UNKNOWN_PROGRESS;
    for (at, read) in frames {
        let step = progress_step(None, *read, mark.as_ref(), *at);
        last = step.progress;
        mark = step.mark;
    }
    (last, mark)
}

#[test]
fn _4486_有進度_畫面實質改變就把最近進度時間更新成現在() {
    let busy = running();
    let after = real("claude-idle-after-reply.txt");
    let (progress, _) = walk(&[(T0, ScreenRead::Seen(&busy)), (T0 + 3 * MINUTE, ScreenRead::Seen(&busy)), (T0 + 4 * MINUTE, ScreenRead::Seen(&after))]);
    assert_eq!(progress, Progress { last_progress_at: Some(T0 + 4 * MINUTE), via: ProgressVia::Screen });
    assert_eq!(progress.via.contract_via(), Some("screen"));
}

#[test]
fn _4486_長時間無進度_同一幅畫面十一分鐘_最近進度時間停在第一次看到() {
    let busy = running();
    let frames: Vec<(u64, ScreenRead<'_>)> = (0..=11).map(|m| (T0 + m * MINUTE, ScreenRead::Seen(busy.as_str()))).collect();
    let (progress, _) = walk(&frames);
    assert_eq!(progress, Progress { last_progress_at: Some(T0), via: ProgressVia::Screen });
}

#[test]
fn _4486_讀取失敗回未知_不更新也不重置最近進度時間_和讀到沒變分開() {
    let busy = running();
    let first = progress_step(None, ScreenRead::Seen(&busy), None, T0);
    let failed = progress_step(None, ScreenRead::Failed, first.mark.as_ref(), T0 + 5 * MINUTE);
    assert_eq!(failed.progress, UNKNOWN_PROGRESS, "讀取失敗不能當成畫面沒變");
    assert_eq!(failed.progress.via.contract_via(), None);
    assert_eq!(failed.mark, first.mark, "讀取失敗不更新也不重置計時");
    let unchanged = progress_step(None, ScreenRead::Seen(&busy), failed.mark.as_ref(), T0 + 11 * MINUTE);
    assert_eq!(unchanged.progress, Progress { last_progress_at: Some(T0), via: ProgressVia::Screen }, "讀到了但沒變，最近進度時間還是第一次看到的時間");
    let never_read = progress_step(None, ScreenRead::Failed, None, T0);
    assert_eq!(never_read, ProgressStep { progress: UNKNOWN_PROGRESS, mark: None });
}

fn real_pair() -> (String, String) {
    (real("claude-running-pair-1.txt"), real("claude-running-pair-2.txt"))
}

fn differing_rows(a: &str, b: &str) -> Vec<(String, String)> {
    assert_eq!(a.lines().count(), b.lines().count(), "兩張真樣本要一樣高");
    a.lines().zip(b.lines()).filter(|(x, y)| x != y).map(|(x, y)| (x.to_string(), y.to_string())).collect()
}

#[test]
fn _6331_同一工作前後兩張真樣本_只差忙碌列的字形_已用時間_token數和思考字樣() {
    let (first, second) = real_pair();
    let rows = differing_rows(&first, &second);
    assert_eq!(rows, [("✻ Drizzling… (4s · ↓ 34 tokens · thinking)".to_string(), "· Drizzling… (29s · ↓ 261 tokens · thinking more)".to_string())]);
}

#[test]
fn _6331_同一工作前後兩張真樣本_只有動態內容在變_不算進度() {
    let (first, second) = real_pair();
    assert_eq!(steady_screen(&first), steady_screen(&second));
    let (progress, _) = walk(&[(T0, ScreenRead::Seen(&first)), (T0 + 11 * MINUTE, ScreenRead::Seen(&second))]);
    assert_eq!(progress, Progress { last_progress_at: Some(T0), via: ProgressVia::Screen });
}

#[test]
fn _6331_真樣本多出一行回覆_就算有進度() {
    let (first, second) = real_pair();
    let busy_row = &differing_rows(&first, &second)[0].1;
    let grown = second.replacen(&format!("\n\n{busy_row}"), &format!("\n● c1-sample\n\n{busy_row}"), 1);
    assert_ne!(grown, second, "第二張裡要找得到忙碌列上方的空行");
    let (progress, _) = walk(&[(T0, ScreenRead::Seen(&first)), (T0 + MINUTE, ScreenRead::Seen(&grown))]);
    assert_eq!(progress.last_progress_at, Some(T0 + MINUTE));
}

#[test]
fn _4486_只有動態內容變_spinner字形與已用時間token數不算進度_第二幀由真樣本改動態部分而來() {
    let first = running();
    let later = [
        later_frame_from_real("✶ Mustering…"),
        later_frame_from_real("✢ Mustering… (12s · esc to interrupt)"),
        later_frame_from_real("✳ Mustering… (1m 3s · ↑ 1.2k tokens · esc to interrupt)"),
    ];
    let mut frames = vec![(T0, ScreenRead::Seen(first.as_str()))];
    frames.extend(later.iter().zip(1u64..).map(|(f, m)| (T0 + m * 4 * MINUTE, ScreenRead::Seen(f.as_str()))));
    let (progress, _) = walk(&frames);
    assert_eq!(progress, Progress { last_progress_at: Some(T0), via: ProgressVia::Screen });
}

#[test]
fn _4486_spinner十一種字形輪換都視為同一幅() {
    let steady = steady_screen(&running());
    for glyph in SPINNER_GLYPHS {
        let frame = later_frame_from_real(&format!("{glyph} Mustering…"));
        assert_eq!(steady_screen(&frame), steady, "字形 {glyph}");
    }
}

#[test]
fn _4486_自動封鎖倒數只有秒數在變不算進度() {
    let first = with_countdown("1:46");
    let later = with_countdown("0:09");
    let (progress, _) = walk(&[(T0, ScreenRead::Seen(&first)), (T0 + 2 * MINUTE, ScreenRead::Seen(&later))]);
    assert_eq!(progress.last_progress_at, Some(T0));
}

#[test]
fn _4486_游標格與行尾空白和換行格式不算進度() {
    let first = running();
    let padded: String = first.split('\n').map(|l| format!("{l}   ")).collect::<Vec<_>>().join("\r\n") + "\r\n\r\n";
    assert_eq!(steady_screen(&padded), steady_screen(&first));
}

#[test]
fn _4486_忙碌列的動詞或後面接的不是括號就照常算變化() {
    let first = running();
    for changed in ["✻ Pondering…", "✻ Mustering… 還有其他內容"] {
        let frame = later_frame_from_real(changed);
        let (progress, _) = walk(&[(T0, ScreenRead::Seen(&first)), (T0 + MINUTE, ScreenRead::Seen(&frame))]);
        assert_eq!(progress.last_progress_at, Some(T0 + MINUTE), "{changed}");
    }
}

#[test]
fn _4486_引擎訊號優先_畫面變了或讀不到都用引擎回報的時間() {
    let busy = running();
    let after = real("claude-idle-after-reply.txt");
    let engine_at = Some(T0 - 20 * MINUTE);
    let first = progress_step(engine_at, ScreenRead::Seen(&busy), None, T0);
    let changed = progress_step(engine_at, ScreenRead::Seen(&after), first.mark.as_ref(), T0 + MINUTE);
    assert_eq!(changed.progress, Progress { last_progress_at: engine_at, via: ProgressVia::Engine });
    assert_eq!(changed.progress.via.contract_via(), Some("engine"));
    let failed = progress_step(engine_at, ScreenRead::Failed, changed.mark.as_ref(), T0 + 2 * MINUTE);
    assert_eq!(failed.progress, Progress { last_progress_at: engine_at, via: ProgressVia::Engine });
    let unsupported = progress_step(engine_at, ScreenRead::Unsupported, None, T0);
    assert_eq!(unsupported.progress, Progress { last_progress_at: engine_at, via: ProgressVia::Engine });
}

#[test]
fn _4486_不支援讀終端又沒有引擎訊號回未知() {
    let step = progress_step(None, ScreenRead::Unsupported, None, T0);
    assert_eq!(step, ProgressStep { progress: UNKNOWN_PROGRESS, mark: None });
}
