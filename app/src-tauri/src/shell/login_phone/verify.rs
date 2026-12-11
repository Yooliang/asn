use crate::device_id::{self, KnownPeers};
use crate::device_relay::{self, canon, pair, Refuse, Request, CLOCK_SKEW_SECS, MAX_LIFETIME_SECS};
use serde_json::{json, Value};

pub const REQ_V1: &str = device_relay::REQ_V;
pub const REQ_V2: &str = "asn-device-login-req-v2";
pub const VENDOR: &str = "claude";
pub const NEED_PAIR: &str = "配對碼不對或已失效。請到那台再執行一次 asn-bridge remote pair 取新的配對碼";
pub const OLD_KEY: &str = "那台記得的是舊的金鑰，請到那台重新配對（asn-bridge remote pair）";
pub const BAD_FORMAT: &str = "要求的格式不對，那台沒有開始授權。請按重來；一直不行，請把手機和那台的 ASN 都更新到最新版";
pub const NOT_FOR_ME: &str = "這個要求不是給這台的，那台沒有開始授權。請確認選對了設備，再按重來";
pub const BAD_SIGNATURE: &str = "要求的簽章驗不過，那台沒有開始授權。請按重來；一直不行，請到那台執行 asn-bridge remote pair 重新配對";

#[derive(Debug, PartialEq, Eq)]
pub enum Trust {
    Known,
    Paired { sign_pub: String, replaces_old: bool },
}

#[derive(Debug, PartialEq, Eq)]
pub struct Approved {
    pub req: Request,
    pub trust: Trust,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Denied {
    pub text: &'static str,
    pub counts: bool,
    pub why: &'static str,
}

fn deny(text: &'static str, why: &'static str) -> Denied {
    Denied { text, counts: false, why }
}

fn counted(text: &'static str, why: &'static str) -> Denied {
    Denied { text, counts: true, why }
}

struct Parsed {
    req: Request,
    proof: Option<String>,
}

fn parse(payload: &str, me: &str, p_node: &str, rid: &str, now: i64) -> Result<Parsed, Denied> {
    let bad = |why| deny(BAD_FORMAT, why);
    if payload.len() > 1024 || !device_relay::node_ok(p_node) {
        return Err(bad("payload too long or bad node"));
    }
    let v: Value = serde_json::from_str(payload).map_err(|_| bad("not json"))?;
    let o = v.as_object().ok_or_else(|| bad("not an object"))?;
    let s = |k: &str| o.get(k).and_then(Value::as_str).map(str::to_string);
    let (Some(ver), Some(prid), Some(t_node), Some(pn), Some(vendor), Some(p_eph_pub), Some(exp)) =
        (s("v"), s("rid"), s("t_node"), s("p_node"), s("vendor"), s("p_eph_pub"), o.get("exp").and_then(Value::as_i64))
    else {
        return Err(bad("missing field"));
    };
    let req = Request { rid: prid, t_node, p_node: pn, vendor, p_eph_pub, exp };
    let proof = match ver.as_str() {
        REQ_V1 if o.len() == 7 => None,
        REQ_V2 if o.len() == 8 => Some(s("pair_proof").filter(|p| p.len() == 64 && p.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))).ok_or_else(|| bad("bad proof field"))?),
        _ => return Err(bad("version or field count")),
    };
    let mut pairs: Vec<(&str, Value)> = vec![
        ("v", json!(ver)),
        ("rid", json!(req.rid)),
        ("t_node", json!(req.t_node)),
        ("p_node", json!(req.p_node)),
        ("vendor", json!(req.vendor)),
        ("p_eph_pub", json!(req.p_eph_pub)),
        ("exp", json!(req.exp)),
    ];
    if let Some(p) = &proof {
        pairs.push(("pair_proof", json!(p)));
    }
    if canon(&pairs) != payload {
        return Err(bad("not canonical"));
    }
    if req.vendor != VENDOR {
        return Err(bad("vendor"));
    }
    if req.t_node != me {
        return Err(deny(NOT_FOR_ME, "t_node mismatch"));
    }
    if req.p_node != p_node || req.rid != rid {
        return Err(bad("backend fields differ from payload"));
    }
    if !device_relay::rid_ok(&req.rid) || device_relay::pub_bytes(&req.p_eph_pub).is_none() {
        return Err(bad("rid or ephemeral key"));
    }
    if req.exp <= now || req.exp > now + MAX_LIFETIME_SECS + CLOCK_SKEW_SECS {
        return Err(deny(Refuse::Expired.text(), "expired or too far"));
    }
    Ok(Parsed { req, proof })
}

pub struct Ask<'a> {
    pub payload: &'a str,
    pub sig: &'a str,
    pub rid: &'a str,
    pub p_node: &'a str,
    pub backend_pub: Option<&'a str>,
}

pub struct Me<'a> {
    pub node: &'a str,
    pub sign_pub: &'a str,
}

pub fn evaluate(me: &Me, ask: &Ask, known: &KnownPeers, live_code: Option<&str>, now: i64) -> Result<Approved, Denied> {
    let Parsed { req, proof } = parse(ask.payload, me.node, ask.p_node, ask.rid, now)?;
    let peer = known.peer(ask.p_node);
    let key_differs = |p: &device_id::KnownPeer| ask.backend_pub.is_some_and(|k| k != p.sign_pub);
    if let Some(p) = peer.filter(|p| p.paired_at.is_some() && !key_differs(p)) {
        if !device_id::verify(&p.sign_pub, ask.payload.as_bytes(), ask.sig) {
            return Err(deny(BAD_SIGNATURE, "known phone signature failed"));
        }
        return Ok(Approved { req, trust: Trust::Known });
    }
    let (Some(code), Some(proof)) = (live_code, proof.as_deref()) else {
        let (text, why) = match peer {
            Some(p) if key_differs(p) || p.paired_at.is_some() => (OLD_KEY, "known phone with other key and no proof"),
            _ => (NEED_PAIR, "no live pairing code or no proof"),
        };
        return Err(deny(text, why));
    };
    let Some(candidate) = ask.backend_pub.or(peer.map(|p| p.sign_pub.as_str())) else {
        return Err(deny(NEED_PAIR, "no candidate key"));
    };
    if !device_id::verify(candidate, ask.payload.as_bytes(), ask.sig) {
        return Err(counted(BAD_SIGNATURE, "candidate signature failed"));
    }
    let parts = pair::ProofParts { t_node: me.node, t_sign_pub: me.sign_pub, p_node: ask.p_node, p_sign_pub: candidate, rid: &req.rid };
    if !pair::verify(code, &parts, proof) {
        return Err(counted(NEED_PAIR, "pair proof failed"));
    }
    let replaces_old = peer.is_some_and(|p| p.sign_pub != candidate);
    Ok(Approved { req, trust: Trust::Paired { sign_pub: candidate.to_string(), replaces_old } })
}
