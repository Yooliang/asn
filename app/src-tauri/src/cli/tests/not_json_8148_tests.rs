use super::*;

fn blocked() -> Fake {
    Fake::start(|_, _| Resp { status: 200, ctype: "text/html", body: "<!doctype html><title>Blocked</title>".into() })
}

#[test]
fn 後台被換成一頁網頁_寄信與群組發言不說已寄出_說不確定有沒有寄出() {
    for args in [&["send", "--to", "PC1", "--body", "x", "--no-reply"][..], &["send", "--room", "r1", "--body", "x"][..]] {
        let b = blocked();
        let f = fx(&b.url(), Some("T-視窗甲"));
        let (c, out, err) = go(&f.env, args, "");
        assert_eq!((c, out.as_str()), (4, ""), "{err}");
        assert!(err.contains("收到的不是 ASN 的回應\n不確定有沒有寄出，重寄前先問對方有沒有收到"), "{err}");
        assert!(read_dir_names(&f.work().join("sent")).is_empty(), "不能記成已寄出");
    }
}

#[test]
fn 後台被換成一頁網頁_名單_群組_收信都說沒有成功_不當成空的() {
    for args in [&["who"][..], &["room", "--rooms"][..], &["recv", "--once"][..], &["recv", "--peek"][..]] {
        let b = blocked();
        let f = fx(&b.url(), Some("T-視窗甲"));
        let (c, out, err) = go(&f.env, args, "");
        assert_eq!((c, out.as_str()), (4, ""), "{args:?} {err}");
        assert!(err.contains("收到的不是 ASN 的回應") && !err.contains("寄出"), "{args:?} {err}");
    }
}

fn json_blocked(text: &'static str) -> Fake {
    Fake::start(move |_, _| Resp { status: 200, ctype: "application/json", body: text.as_bytes().to_vec() })
}

const LOOKS_FINE: [&str; 4] = ["{\"blocked\":true}", "{}", "[]", "\"ok\""];

#[test]
fn 擋下來回的是一小段_json_寄信與群組發言也不說已寄出_說不確定有沒有寄出() {
    for text in LOOKS_FINE {
        for args in [&["send", "--to", "PC1", "--body", "x", "--no-reply"][..], &["send", "--room", "r1", "--body", "x"][..]] {
            let b = json_blocked(text);
            let f = fx(&b.url(), Some("T-視窗甲"));
            let (c, out, err) = go(&f.env, args, "");
            assert_eq!((c, out.as_str()), (4, ""), "{text} {args:?} {err}");
            assert!(err.contains("收到的不是 ASN 的回應\n不確定有沒有寄出，重寄前先問對方有沒有收到"), "{text} {err}");
            assert!(read_dir_names(&f.work().join("sent")).is_empty(), "不能記成已寄出");
        }
    }
}

#[test]
fn 擋下來回的是一小段_json_名單_群組_收信也說沒有成功_不當成空的() {
    for text in LOOKS_FINE {
        for args in [&["who"][..], &["room", "--rooms"][..], &["recv", "--once"][..], &["recv", "--peek"][..]] {
            let b = json_blocked(text);
            let f = fx(&b.url(), Some("T-視窗甲"));
            let (c, out, err) = go(&f.env, args, "");
            assert_eq!((c, out.as_str()), (4, ""), "{text} {args:?} {err}");
            assert!(err.contains("收到的不是 ASN 的回應") && !err.contains("寄出"), "{text} {args:?} {err}");
        }
    }
}
