use super::inbox_ledger::seq_of;
use super::ledger_cloud::*;
use super::ledger_desk::*;
use super::ledger_files::{Access, Ledger};
use super::ledger_kit_tests::*;
use serde_json::json;

#[cfg(unix)]
#[test]
fn 帳本區_資料夾只有本人進得去_每個檔只有本人讀得到() {
    use std::os::unix::fs::PermissionsExt;
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    ok(d.claim(A, "w1", T0));
    let mut stack = vec![d.ledger.root.clone()];
    let (mut dirs, mut files) = (0, 0);
    while let Some(p) = stack.pop() {
        let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
        if p.is_dir() {
            dirs += 1;
            assert_eq!(mode, 0o700, "{}", p.display());
            stack.extend(std::fs::read_dir(&p).unwrap().map(|e| e.unwrap().path()));
        } else {
            files += 1;
            assert_eq!(mode, 0o600, "{}", p.display());
        }
    }
    assert_eq!((dirs, files), (2, 5), "寫者鎖、對話鎖、熱檔、狀態檔、帳本都要在");
}

#[cfg(unix)]
#[test]
fn 帳本區_資料夾本來就太寬也會收緊() {
    use std::os::unix::fs::PermissionsExt;
    let d = desk();
    std::fs::create_dir(&d.ledger.root).unwrap();
    std::fs::set_permissions(&d.ledger.root, std::fs::Permissions::from_mode(0o755)).unwrap();
    let _w = d.writer();
    assert_eq!(std::fs::metadata(&d.ledger.root).unwrap().permissions().mode() & 0o777, 0o700);
}

#[test]
fn 熱檔寫到一半斷電_斷在哪一個位元組都不會少也不會重() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 3);
    let state_before = d.text("state.json");
    let before = std::fs::read(d.file("jsonl")).unwrap();
    ok(ledger_accept(&w, &book(), &batch(views(A, 4..=5), 3, 5)));
    let after = std::fs::read(d.file("jsonl")).unwrap();
    assert_eq!(&after[..before.len()], &before[..], "只往後加");
    for cut in before.len()..=after.len() {
        std::fs::write(d.file("jsonl"), &after[..cut]).unwrap();
        std::fs::write(d.file("state.json"), &state_before).unwrap();
        let since = ok(ledger_sync(&w, &book(), &json!({}), T0))["written_seq"].as_i64().unwrap();
        assert!((3..=5).contains(&since), "斷在 {cut}：從 {since} 接著拉");
        ok(ledger_accept(&w, &book(), &batch(views(A, since + 1..=5), since, 5)));
        assert_eq!(d.text("jsonl").trim_end(), String::from_utf8_lossy(&after).trim_end(), "斷在 {cut}");
    }
}

#[test]
fn 加行_寫完才落盤() {
    let f = include_str!("../util/private_fs.rs").split("fn append_line_durable(").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(f.find("f.write_all(").unwrap() < f.find("f.sync_all()").unwrap());
}

#[test]
fn 帳本寫到一半斷電_沒寫完的那筆不算_寫完的都算() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 3);
    let state_before = d.text("state.json");
    ok(d.claim(A, "w1", T0));
    let full = std::fs::read(d.file("ledger.jsonl")).unwrap();
    for cut in 0..=full.len() {
        std::fs::write(d.file("ledger.jsonl"), &full[..cut]).unwrap();
        std::fs::write(d.file("state.json"), &state_before).unwrap();
        let line_ends = full[..cut].iter().filter(|b| **b == b'\n').count();
        let whole = if full.get(cut) == Some(&b'\n') { line_ends + 1 } else { line_ends };
        let got = ok(d.claim(A, "w2", T0 + 1));
        assert_eq!(seqs(&got["claimed"]), (whole as i64 + 1..=3).collect::<Vec<_>>(), "斷在 {cut}");
        assert_eq!(seqs(&ok(d.claim(A, "w3", T0 + 11 * MINUTE))["claimed"]), vec![1, 2, 3], "斷在 {cut}：期限到了都能重領");
    }
}

#[test]
fn 熱檔中間壞一行_那一號不會被當成沒有_補拉後補回原位() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 4);
    let good = d.text("jsonl");
    let broken: String = good.lines().enumerate().map(|(i, l)| if i == 1 { "{\"v\":1,壞\n".into() } else { format!("{l}\n") }).collect();
    std::fs::write(d.file("jsonl"), broken).unwrap();
    let got = d.claim(A, "w1", T0);
    assert_eq!(got, json!({"error": "need_views", "ranges": [[2, 2]]}));
    assert_eq!(ok(ledger_sync(&w, &book(), &json!({}), T0))["missing"], json!({A: [[2, 2]]}));
    let filled = ok(ledger_accept(&w, &book(), &fill_for(A, vec![view(2, true)], 1, 2)));
    assert_eq!((seqs(&filled["woken"][A]), &filled["pull"]), (vec![2], &json!(false)));
    assert_eq!(d.text("jsonl"), good);
    assert_eq!(seqs(&ok(d.claim(A, "w1", T0))["claimed"]), vec![1, 2, 3, 4]);
}

#[test]
fn 比較新的版本寫的狀態檔_不蓋掉() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    let newer = d.text("state.json").replacen("\"v\":1", "\"v\":2", 1);
    std::fs::write(d.file("state.json"), &newer).unwrap();
    for got in [ledger_sync(&w, &book(), &members(&[(A, 0)]), T0), ledger_accept(&w, &book(), &batch(views(A, 2..=2), 1, 2)), d.claim(A, "w1", T0)] {
        assert_eq!(got, json!({"error": "unknown_version"}));
    }
    assert_eq!(d.text("state.json"), newer);
}

#[test]
fn 對話編號不合規則_一個檔都不碰() {
    let d = desk();
    let w = d.writer();
    for bad in ["", "../x", "a/b", "a.b", "群組", &"x".repeat(33)] {
        assert_eq!(ledger_sync(&w, &json!({"room": bad}), &members(&[(A, 0)]), T0), json!({"error": "bad_request"}), "{bad}");
    }
    assert!(!d.ledger.root.join("rooms").exists());
    assert_eq!(ledger_sync(&w, &json!("accounts"), &json!({}), T0), json!({"error": "not_supported"}));
}

#[test]
fn 狀態檔是別的對話的_不讀() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    std::fs::copy(d.file("state.json"), d.ledger.file("r2", "state.json")).unwrap();
    assert_eq!(ledger_read(&d.ledger, &json!({"room": "r2"}), A, &json!({"from": 1, "to": 9})), json!({"error": "bad_request"}));
}

#[test]
fn 沒有的對話_讀的人不會留下空檔() {
    let d = desk();
    let _w = d.writer();
    assert_eq!(d.claim(A, "w1", T0), json!({"error": "not_member"}));
    assert_eq!(ledger_list(&d.ledger, A), json!({"ok": true, "rooms": []}));
    assert!(!d.ledger.root.join("rooms").exists());
}

#[test]
fn 寫者只有一個_放掉之後別人接得手() {
    let d = desk();
    let first = d.writer();
    let second = Ledger::at(d.home.path()).writer();
    assert_eq!(second.err(), Some(json!({"error": "not_writer"})));
    drop(first);
    assert!((0..100_000).any(|_| Ledger::at(d.home.path()).writer().is_ok()));
}

#[test]
fn 讀的人可以同時讀_寫的人要等讀完() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    let one = d.ledger.room(&book(), Access::Look).ok().unwrap();
    let two = d.ledger.room(&book(), Access::Look).ok().unwrap();
    assert_eq!((one.end, two.end), (1, 1));
    assert!(super::file_lock::try_exclusive(&d.file("lock")).unwrap().is_none());
    drop((one, two));
    assert!(super::file_lock::exclusive(&d.file("lock")).is_ok());
}

#[test]
fn 鎖放開就是放開_剛開出去的程式還拿著同一個檔也一樣() {
    let d = desk();
    let path = d.file("lock");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let held = super::file_lock::try_exclusive(&path).unwrap().unwrap();
    let child = held.inherited();
    assert!(super::file_lock::try_exclusive(&path).unwrap().is_none());
    drop(held);
    assert!(super::file_lock::try_exclusive(&path).unwrap().is_some());
    drop(child);
}

#[test]
fn 狀態檔壞掉_讀的人先停住_寫者重建_領走沒做完的還在() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 4);
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1, 2], T0);
    for (turn, wreck) in ["", "{\"v\":1", "[]"].into_iter().enumerate() {
        std::fs::write(d.file("state.json"), wreck).unwrap();
        let by = format!("again{turn}");
        assert_eq!(d.claim(A, &by, T0), json!({"error": "broken_state"}));
        let mut cloud = members(&[(A, 0)]);
        cloud["cursors"] = json!({A: {"read_seq": 4}});
        assert_eq!(ok(ledger_sync(&w, &book(), &cloud, T0))["written_seq"], 4);
        assert_eq!(d.cursor(A)["acked_seq"], 2, "還有第 3、4 則沒做完");
        assert_eq!(seqs(&ok(d.claim(A, &by, T0 + (turn as i64 + 1) * 11 * MINUTE))["again"]), vec![3, 4]);
    }
}

#[test]
fn 狀態檔壞掉或不見_還沒排好座位以前一直講得出來_不會變成沒有這個對話() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    let broken = json!({"error": "broken_state"});
    let told = |when: &str| {
        assert_eq!(ledger_list(&d.ledger, A)["rooms"], json!([{"room": "r1", "error": "broken_state"}]), "{when}");
        assert_eq!(d.claim(A, "w1", T0), broken, "{when}");
    };
    for gone in [false, true] {
        if gone {
            std::fs::remove_file(d.file("state.json")).unwrap();
        } else {
            std::fs::write(d.file("state.json"), "{").unwrap();
        }
        told("一開始");
        ok(ledger_boot(&w));
        told("開機之後");
        ok(ledger_sync(&w, &book(), &json!({"members": null}), T0));
        told("名單還拿不到");
        ok(ledger_sync(&w, &book(), &json!({"members": [{"id": A}]}), T0));
        told("還不知道他從哪一號看得到");
        d.seated(&w, &[(A, 0)]);
        assert_eq!(ok(ledger_list(&d.ledger, A))["rooms"][0]["todo"], 2);
    }
    std::fs::write(d.file("state.json"), "{").unwrap();
    d.seated(&w, &[]);
    assert_eq!(d.claim(A, "w1", T0), json!({"error": "not_member"}), "後台說沒有人在了，就不再說壞掉");
}
