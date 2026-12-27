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
