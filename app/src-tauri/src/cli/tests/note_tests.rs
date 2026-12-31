use crate::i18n::text;
use super::*;
use crate::bridge::directory_snapshot::{self, Entry};

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";

fn known(url: &str) -> Fx {
    let f = fx(url, Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f
}

fn backend(status: u16, error: &'static str, note: Value) -> Fake {
    Fake::start(move |req: &Req, _| match (req.action().as_str(), status) {
        ("partner_note_set", 200) => Resp::ok(json!({"partner_id": ME, "note_at": null})),
        ("partner_note", 200) => Resp::ok(json!({"partner_id": ME, "note": note, "note_at": null})),
        _ => Resp::json(status, json!({"error": error})),
    })
}

#[test]
fn _2040_固定提醒_好幾行原樣送出_金鑰先遮掉_清掉送空字串() {
    assert!(crate::cli::is_subcommand(&["note".to_string()]), "執行檔要認得這個指令，不能去開視窗");
    let b = backend(200, "", Value::Null);
    let f = known(&b.url());
    let (c, out, err) = go(&f.env, &["note", "set", " 先看 #9005\r\n  token=abcdef123456\n"], "");
    assert_eq!((c, out.trim()), (0, "note updated"), "{err}");
    let (c, out, _) = go(&f.env, &["note", "clear"], "");
    assert_eq!((c, out.trim()), (0, "note cleared"));
    let sent: Vec<_> = b.of("partner_note_set").iter().map(|r| r.json()).collect();
    assert_eq!(sent, vec![json!({"partner_id": ME, "text": "先看 #9005\n  token=［已遮蔽］"}), json!({"partner_id": ME, "text": ""})]);
}

#[test]
fn _2040_看固定提醒_印出全文_沒寫過就說沒有() {
    for (note, want) in [(json!("第一行\n第二行"), "第一行\n第二行"), (Value::Null, "no note")] {
        let b = backend(200, "", note);
        let f = known(&b.url());
        let (c, out, err) = go(&f.env, &["note", "show"], "");
        assert_eq!((c, out.trim()), (0, want), "{err}");
        assert!(b.of("partner_note")[0].param("partner").as_deref() == Some(ME));
    }
}

#[test]
fn _2040_固定提醒_空的_太長_參數不對_都在本機擋下() {
    let b = backend(200, "", Value::Null);
    let f = known(&b.url());
    let (long, full) = ("字".repeat(501), "字".repeat(500));
    for args in [vec!["note", "set", "  "], vec!["note", "set", &long], vec!["note", "set", "兩個", "字"], vec!["note"], vec!["note", "set"]] {
        let (c, _, err) = go(&f.env, &args, "");
        assert_eq!(c, 1, "{args:?} {err}");
    }
    assert_eq!(b.count(), 0);
    assert_eq!(go(&f.env, &["note", "set", &full], "").0, 0, "剛好 500 字");
}

#[test]
fn _2040_固定提醒_後台認不得夥伴_還沒更新_認不出視窗_各有各的說法() {
    for (error, why) in [("partner_not_found", text("zh-Hant", "cli.note_not_listed", &[])), ("not_found", text("zh-Hant", "cli.note_not_yet", &[]))] {
        let b = backend(404, error, Value::Null);
        let f = known(&b.url());
        let (c, _, err) = go(&f.env, &["note", "set", "記得"], "");
        assert_eq!(c, 4);
        assert!(err.contains(&why), "{err}");
    }
    let b = backend(200, "", Value::Null);
    let f = fx(&b.url(), Some("T-視窗甲"));
    assert_eq!(go(&f.env, &["note", "set", "記得"], "").0, 2);
    assert_eq!(b.count(), 0);
}

#[test]
fn _2040_看固定提醒失敗不能說沒存到_查用法不會蓋掉原本那份() {
    let b = backend(500, "internal", Value::Null);
    let f = known(&b.url());
    for (args, want) in [(vec!["note", "show"], "這次讀不到固定提醒："), (vec!["note", "clear"], "固定提醒沒有存到：")] {
        let (c, _, err) = go(&f.env, &args, "");
        assert_eq!(c, 4);
        assert!(err.starts_with(want), "{args:?} {err}");
    }
    let asked = b.count();
    for sub in ["set", "show", "clear"] {
        for how in ["--help", "-h"] {
            let (c, out, err) = go(&f.env, &["note", sub, how], "");
            assert!(c == 0 && out.contains("asn note set"), "{sub} {how} {out} {err}");
        }
    }
    assert_eq!(b.count(), asked);
}
