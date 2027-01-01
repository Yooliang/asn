use super::*;

fn ask(to: usize) -> Value {
    json!({ "partner": format!("p_{:020x}", 1), "to": format!("PHONE{to}"), "fresh": false })
}

fn who(watches: &[Watch]) -> Vec<&str> {
    watches.iter().map(|w| w.who.1.as_str()).collect()
}

#[test]
fn 看的人_9256_七十五秒沒續問就停_續問就接著看() {
    let start = Instant::now();
    let at = |secs: u64| start + Duration::from_secs(secs);
    let mut watches = vec![];
    take(&mut watches, &ask(1), start);
    take(&mut watches, &ask(2), start);
    take(&mut watches, &ask(2), at(30));
    watches = due(&mut watches, at(74));
    assert_eq!(who(&watches), ["PHONE1", "PHONE2"]);
    watches = due(&mut watches, at(75));
    assert_eq!(who(&watches), ["PHONE2"], "沒續問的那一位停掉");
    assert!(due(&mut watches, at(105)).is_empty(), "最後一次續問過七十五秒也停");
}

#[test]
fn 看的人_9256_同時最多十六位_最久沒續問的先讓() {
    let mut watches = vec![];
    let start = Instant::now();
    (1..=17).for_each(|to| take(&mut watches, &ask(to), start));
    assert_eq!((watches.len(), who(&watches)[0]), (16, "PHONE2"));
    take(&mut watches, &ask(2), start);
    take(&mut watches, &ask(18), start);
    assert_eq!((watches.len(), who(&watches)[0]), (16, "PHONE4"));
}

#[test]
fn 送的步驟_9256_一次最多二十輪_多的讓舊的先走() {
    let runs = |n: usize| (0..n).map(|i| json!({ "mail": format!("m{i}") })).collect::<Vec<_>>();
    let sent = fitting(runs(23));
    assert_eq!((sent.len(), sent[0]["mail"].as_str(), sent[19]["mail"].as_str()), (20, Some("m3"), Some("m22")), "後台一次只收二十輪，多了整包退回");
    assert_eq!(fitting(runs(20)).len(), 20);
}
