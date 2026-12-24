use super::ledger_cloud::*;
use super::ledger_desk::*;
use super::ledger_files::{Ledger, Writer};
use serde_json::{json, Value};
use std::path::PathBuf;

pub(crate) const T0: i64 = 1_798_070_400_000;
pub(crate) const MINUTE: i64 = 60_000;
pub(crate) const DAY: i64 = 86_400_000;
pub(crate) const A: &str = "p:a";
pub(crate) const B: &str = "p:b";

pub(crate) struct Desk {
    pub(crate) home: tempfile::TempDir,
    pub(crate) ledger: Ledger,
}

pub(crate) fn desk() -> Desk {
    let home = tempfile::tempdir().unwrap();
    let ledger = Ledger::at(home.path());
    Desk { home, ledger }
}

pub(crate) fn book() -> Value {
    json!({"room": "r1"})
}

pub(crate) fn at_text(ms: i64) -> String {
    let (y, m, d) = super::timeutil::civil_from_days(ms.div_euclid(DAY));
    let s = ms.rem_euclid(DAY) / 1000;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", s / 3600, s / 60 % 60, s % 60)
}

pub(crate) fn view(seq: i64, for_me: bool) -> Value {
    view_at(seq, for_me, T0)
}

pub(crate) fn view_at(seq: i64, for_me: bool, ms: i64) -> Value {
    json!({"seq": seq, "at": at_text(ms), "from": "~u:1", "from_name": "王小明", "from_kind": "human", "trust": "owner", "body": format!("第{seq}則：請幫我看這張圖"), "for_me": for_me, "wake": {"rank": 1, "total": 1}})
}

pub(crate) fn views(member: &str, seqs: std::ops::RangeInclusive<i64>) -> Value {
    json!({ member: seqs.map(|s| view(s, true)).collect::<Vec<_>>() })
}

pub(crate) fn batch(views: Value, since: i64, last: i64) -> Value {
    json!({"views": views, "since": since, "seen_from": 0, "last_seq": last, "full": false})
}

pub(crate) fn fill_for(member: &str, list: Vec<Value>, since: i64, last: i64) -> Value {
    let mut b = batch(json!({ member: list }), since, last);
    b["fill"] = json!(member);
    b
}

pub(crate) fn members(list: &[(&str, i64)]) -> Value {
    json!({"kind": "group", "members": list.iter().map(|(id, from)| json!({"id": id, "visible_from_seq": from})).collect::<Vec<_>>()})
}

pub(crate) fn ok(v: Value) -> Value {
    assert_eq!(v["ok"], true, "{v}");
    v
}

pub(crate) fn seqs(list: &Value) -> Vec<i64> {
    list.as_array().expect("list").iter().map(|r| r["seq"].as_i64().or(r.as_i64()).expect("seq")).collect()
}

impl Desk {
    pub(crate) fn writer(&self) -> Writer {
        self.ledger.writer().expect("writer")
    }

    pub(crate) fn file(&self, kind: &str) -> PathBuf {
        self.ledger.file("r1", kind)
    }

    pub(crate) fn text(&self, kind: &str) -> String {
        std::fs::read_to_string(self.file(kind)).unwrap_or_default()
    }

    pub(crate) fn state(&self) -> Value {
        serde_json::from_str(&self.text("state.json")).expect("state")
    }

    pub(crate) fn cursor(&self, member: &str) -> Value {
        self.state()["seats"][member]["cursor"].clone()
    }

    pub(crate) fn seated(&self, w: &Writer, list: &[(&str, i64)]) -> Value {
        ok(ledger_sync(w, &book(), &members(list), T0))
    }

    pub(crate) fn with_letters(&self, w: &Writer, n: i64) {
        self.seated(w, &[(A, 0)]);
        ok(ledger_accept(w, &book(), &batch(views(A, 1..=n), 0, n)));
    }

    pub(crate) fn claim(&self, member: &str, by: &str, now: i64) -> Value {
        ledger_claim(&self.ledger, &book(), member, by, now)
    }

    pub(crate) fn mark(&self, member: &str, mark: Value, now: i64) -> Value {
        ledger_mark(&self.ledger, &book(), member, &mark, now)
    }

    pub(crate) fn done(&self, member: &str, by: &str, list: &[i64], now: i64) -> Value {
        ok(self.mark(member, json!({"step": "done", "by": by, "seqs": list}), now))
    }
}
