use super::*;

const ID: &str = "00000000-0000-0000-0000-000000000001";

fn backend_room(missing: Value) -> Fake {
    Fake::start(move |req: &Req, port: u16| {
        if req.method == "PUT" {
            return Resp::bytes(200, vec![]);
        }
        match req.action().as_str() {
            "attach_init" => Resp::ok(json!({"id": ID, "upload_url": format!("http://127.0.0.1:{port}/upload/1?token=t")})),
            "room_post" => {
                let mut r = json!({"seq": 7});
                if !missing.is_null() {
                    r["attachments_missing"] = missing.clone();
                }
                Resp::ok(r)
            }
            _ => Resp::ok(json!({"ok": true})),
        }
    })
}

#[test]
fn 群組的附件沒附上_說缺哪個_結束碼_5_不重送_沒缺或舊後台照舊() {
    for (missing, code) in [(json!([ID]), 5), (json!([]), 0), (Value::Null, 0)] {
        let b = backend_room(missing);
        let f = fx(&b.url(), Some("T-視窗甲"));
        let p = f.home.join("a.pdf");
        std::fs::write(&p, [b"%PDF-1.4\n".as_slice(), &[b'x'; 80]].concat()).unwrap();
        let (c, out, err) = go(&f.env, &["send", "--room", "r1", "--file", p.to_str().unwrap(), "--body", "看這個"], "");
        assert_eq!(c, code, "{err}");
        assert!(out.starts_with("posted room=r1 seq=7"), "{out}");
        assert_eq!(err.contains("訊息已送出，但 a.pdf 沒附上，請再寄一次這個附件"), code == 5, "{err}");
        assert_eq!(b.of("room_post").len(), 1);
    }
}
