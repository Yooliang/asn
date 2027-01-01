use super::*;

const MIN: u64 = 60_000;

async fn paired() -> H {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    assert!(!kept(&h).is_empty());
    h
}

fn kept(h: &H) -> Vec<String> {
    let names = std::fs::read_dir(h.ledger().join("rooms")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned());
    names.filter(|n| !n.ends_with(".lock")).collect()
}

fn refuse(h: &H, reason: Option<&'static str>) {
    let mut s = h.fr.st.lock().unwrap();
    s.dm.refuse = true;
    s.dm.refuse_reason = reason;
}

#[tokio::test]
async fn _5162_後台明說這把金鑰被撤銷_馬上清掉本機的信_鎖檔留著_只清一次() {
    let mut h = paired().await;
    refuse(&h, Some("revoked"));
    h.core.pull("poll", T0 + 2).await;
    assert!(kept(&h).is_empty(), "{:?}", kept(&h));
    assert!(h.ledger().join("rooms").join(format!("{ROOM}.lock")).exists() && h.ledger().join("node.writer.lock").exists());
    for i in 3..6 {
        h.core.pull("poll", T0 + i).await;
    }
    assert_eq!(h.core.log.count("this device was removed"), 1);
}

#[tokio::test]
async fn _5162_不認得_沒說原因_後台壞掉_斷線_被拒再久都不清() {
    for reason in [Some("unknown"), Some("disabled"), None] {
        let mut h = paired().await;
        refuse(&h, reason);
        for i in 0..15 {
            h.core.pull("poll", T0 + 2 + i * 5 * MIN).await;
        }
        assert!(!kept(&h).is_empty(), "{reason:?}");
    }
    let mut h = paired().await;
    h.fr.st.lock().unwrap().fail_inbox = 200;
    for i in 0..15 {
        h.core.pull("poll", T0 + 2 + i * 5 * MIN).await;
    }
    assert!(!kept(&h).is_empty());
}

#[tokio::test]
async fn _5162_撤銷後又通過_重新收信_下次再撤銷照樣清() {
    let mut h = paired().await;
    refuse(&h, Some("revoked"));
    h.core.pull("poll", T0 + 2).await;
    h.fr.st.lock().unwrap().dm.refuse = false;
    h.fr.say(2, letter(2, json!({})));
    h.core.pull("poll", T0 + 3).await;
    h.core.pull("poll", T0 + 4).await;
    assert!(!kept(&h).is_empty());
    refuse(&h, Some("revoked"));
    h.core.pull("poll", T0 + 5).await;
    assert!(kept(&h).is_empty(), "{:?}", kept(&h));
}

#[tokio::test]
async fn _5162_開關關回去之後才被撤銷_留在這台的信一樣清() {
    let mut h = paired().await;
    h.fr.st.lock().unwrap().dm.on = false;
    h.core.pull("poll", T0 + 2).await;
    assert!(!kept(&h).is_empty());
    refuse(&h, Some("revoked"));
    h.core.pull("poll", T0 + 3).await;
    assert!(kept(&h).is_empty(), "{:?}", kept(&h));
}

#[tokio::test]
async fn _5162_沒開過開關的機器被撤銷_不建帳本() {
    let mut h = harness(&TWO).await;
    refuse(&h, Some("revoked"));
    h.core.pull("poll", T0 + 1).await;
    assert!(!h.work.path().join("ledger-home").exists());
}
