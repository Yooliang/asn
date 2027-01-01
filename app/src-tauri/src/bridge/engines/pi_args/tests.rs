use super::*;

fn v(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

#[test]
fn _4975_只帶型號與供應商_其餘不認得的丟掉並記名字() {
    let got = plan(&v(&["--provider", "minimax", "--model", "glm-4.6:high", "-e", "./a.ts", "--api-key", "sk-x", "--thinking", "high", "--verbose", "-a"]), &[]);
    assert_eq!(got.keep, v(&["--provider", "minimax", "--model", "glm-4.6:high"]));
    assert_eq!(got.dropped, v(&["-e", "--api-key", "--thinking", "--verbose", "-a"]));
}

#[test]
fn _4975_選對話的旗標與第一句話不算沒帶過來_兩個槓以後都是提示() {
    let got = plan(&v(&["-c", "--session", "abc", "--fork", "def", "@a.png", "請看圖", "--model", "m1", "--", "--api-key", "x"]), &[]);
    assert_eq!(got.keep, v(&["--model", "m1"]));
    assert!(got.dropped.is_empty());
}

#[test]
fn _4975_缺值_不安全的值_等號寫法都不帶() {
    assert_eq!(plan(&v(&["--model"]), &[]).dropped, v(&["--model"]));
    let got = plan(&v(&["--model", "--api-key", "--provider", "a;rm -rf", "--model=glm"]), &[]);
    assert!(got.keep.is_empty(), "{got:?}");
    assert_eq!(got.dropped, v(&["--model", "--api-key", "--provider"]));
}

#[test]
fn _4975_同一個旗標給兩次用最後一次_啟動設定已經指定的不重複加() {
    assert_eq!(plan(&v(&["--model", "a", "--model", "b"]), &[]).keep, v(&["--model", "b"]));
    let got = plan(&v(&["--provider", "p", "--model", "m"]), &v(&["--model", "x"]));
    assert_eq!(got.keep, v(&["--provider", "p"]));
    assert_eq!(got.dropped, v(&["--model"]));
}

#[test]
fn _4975_旗標名字只留安全字元_值不進記錄() {
    let got = plan(&v(&["--bad;name=sk-secret", "--ok-flag=sk-secret"]), &[]);
    assert_eq!(got.dropped, v(&["不明參數", "--ok-flag"]));
    assert!(!format!("{got:?}").contains("sk-secret"));
}

#[test]
fn _1918_啟動設定有同一個旗標_值一樣才算帶過去了() {
    let profile = v(&["--thinking", "high", "--verbose"]);
    assert!(plan(&v(&["--thinking", "high", "--verbose", "請看圖"]), &profile).dropped.is_empty());
    assert_eq!(plan(&v(&["--thinking", "low", "--verbose"]), &profile).dropped, v(&["--thinking"]));
    assert_eq!(plan(&v(&["--thinking"]), &profile).dropped, v(&["--thinking"]));
}

#[test]
fn _1918_用等號寫的旗標要整串一樣才算帶過去了() {
    let flags = Flags { equals: true, ..PI };
    let dropped = |run: &str| plan_with(&flags, &v(&[run, "請看圖"]), &v(&["--thinking=high", "-e", "./a.ts"])).dropped;
    assert!(dropped("--thinking=high").is_empty());
    assert_eq!(dropped("--thinking=low"), v(&["--thinking"]));
    assert!(plan_with(&flags, &v(&["--thinking=high", "請看圖"]), &v(&["--thinking=high", "./a.ts"])).dropped.is_empty(), "後面接的不是它的值");
}
