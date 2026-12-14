use super::owner_at;

fn body_of<'a>(code: &'a str, func: &str) -> &'a str {
    let at = code.find(&format!("pub fn {func}(")).unwrap_or_else(|| panic!("找不到 {func}"));
    code[at..].split("\n}\n").next().unwrap()
}

#[test]
fn 守門_電腦版選對以後要本人按允許才記住() {
    let rs = include_str!("../../lib/view_backend.rs").replace("\r\n", "\n");
    let code = &crate::settings::src_scan::prod_source(&rs);
    let body = code.split("fn device_known_answer(").nth(1).expect("有電腦版作答指令").split("\n}\n").next().unwrap();
    let (ask, keep) = (body.find("ask_known_ok(").expect("要問本人"), body.find("confirm_passed(").expect("要確認"));
    assert!(ask < keep, "問完才記住");
    assert!(body.contains("|_| allowed"), "本人的回答要交給確認那一步");
}

#[test]
fn 守門_四選一_先取走過關的題目才確認_回答不記住_答案不進日誌與事件() {
    let rs = include_str!("../known_ask.rs").replace("\r\n", "\n");
    let code = &crate::settings::src_scan::prod_source(&rs);
    let phone = include_str!("../../android/android.rs").replace("\r\n", "\n");
    let phone = &crate::settings::src_scan::prod_source(&phone);
    let confirm = body_of(code, "confirm_passed");
    let (t, c) = (confirm.find("take_passed(").expect("要先取走過關的題目"), confirm.find("live::confirm(").expect("要確認"));
    assert!(t < c, "take_passed 在 live::confirm 之前");
    assert!(confirm.find("verified(&node)").expect("要過呼叫端的本人確認") < c);
    assert!(confirm.contains("fingerprint(&sign_pub)"), "指紋由記住的公鑰在 Rust 重算，不收畫面給的");
    assert!(!confirm.contains("fp:"), "確認不收指紋參數");
    let ans = body_of(code, "answer");
    for bad in ["confirmed", "confirm(", "remember(", "live::confirm", "live::see", "live::known", "live::pick_prepare", "set_confirmed", "confirmed_at"] {
        assert!(!ans.contains(bad), "回答不能記住任何東西：{bad}");
    }
    for (pat, only) in [("live::pick_record_wrong(", &["answer"][..]), ("live::pick_block(", &["answer"][..]), ("live::pick_prepare(", &["challenge"][..])] {
        let o: Vec<String> = code.match_indices(pat).map(|(i, _)| owner_at(code, i)).collect();
        assert!(!o.is_empty() && o.iter().all(|f| only.contains(&f.as_str())), "{pat} 只有 {only:?} 能叫：{o:?}");
    }
    for (i, _) in phone.match_indices("live::pick_block(") {
        assert_eq!(owner_at(phone, i), "android_known_scan_confirm");
    }
    assert!(!phone.contains("live::pick_record_wrong(") && !phone.contains("live::pick_prepare("));
    assert!(ans.contains("pick_record_wrong(") && ans.contains("pick_block("), "回答要把答錯記到檔案");
    assert!(ans.find("pick_gate(").unwrap() < ans.find("known_pick::answer(").unwrap(), "先看有沒有被鎖住、擋住，才判斷答案");
    let chal = body_of(code, "challenge");
    for (name, b) in [("challenge", chal), ("answer", ans), ("confirm", confirm)] {
        for bad in ["emit", "ui_log", concat!("print", "ln!"), concat!("db", "g!"), "tracing::", "log::", "olog!", "format!"] {
            assert!(!b.contains(bad), "known_ask::{name} 不能有：{bad}");
        }
    }
    assert_eq!(chal.matches("elog!").count() + confirm.matches("elog!").count(), 0);
    assert_eq!(ans.matches("elog!").count(), 1);
    let line = ans.split("elog!(").nth(1).unwrap().split(");").next().unwrap();
    assert_eq!(line, "\"本人表示指紋選項都和那台不一樣，沒有記住\"", "只有這一句，不帶任何變數");
    assert!(chal.contains("prep.sign_pub") && !chal.contains("fingerprint"), "正確指紋由 known_pick 用記住的公鑰算");
    for bad in ["\"answer\"", "pick_wrong", "pick_lock", "\"pick\""] {
        assert!(!chal.contains(bad), "出題的回傳不能有：{bad}");
    }
    assert!(chal.contains("\"options\": prep.options") && chal.contains("\"minutes\": minutes"));
    let kp = include_str!("../known_pick.rs").replace("\r\n", "\n");
    let kp = &crate::settings::src_scan::prod_source(&kp);
    for bad in ["elog!", "olog!", concat!("print", "ln!"), concat!("db", "g!"), "log::", "tracing::", "emit", "ui_log"] {
        assert!(!kp.contains(bad), "known_pick.rs 不能有：{bad}");
    }
    for (i, _) in code.match_indices("known_pick::") {
        let f = owner_at(code, i);
        assert!(["challenge", "node_of", "answer", "confirm_passed"].contains(&f.as_str()), "{f}");
    }
    for (i, _) in phone.match_indices("known_pick::") {
        assert_eq!(owner_at(phone, i), "android_known_forget");
    }
}
