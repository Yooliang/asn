use super::verify::{REQ_V2, VENDOR};
use crate::device_id::{load_or_create, DeviceKey, KnownPeers};
use crate::device_relay::{canon, new_request, pair, Pending};
use serde_json::{json, Value};

pub const T_NODE: &str = "TNODE";
pub const P_NODE: &str = "PNODE";
pub const CODE: &str = "7QK2M9XD4TH8WPVC";

pub fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

pub struct World {
    pub dir: tempfile::TempDir,
    pub node_key: DeviceKey,
    pub phone_key: DeviceKey,
    _keep: Vec<tempfile::TempDir>,
}

pub fn key() -> (tempfile::TempDir, DeviceKey) {
    let d = tempfile::tempdir().unwrap();
    let k = load_or_create(d.path(), &crate::auth::PlainFile).unwrap();
    (d, k)
}

pub fn world() -> World {
    let (d1, node_key) = key();
    let (d2, phone_key) = key();
    let dir = tempfile::tempdir().unwrap();
    World { dir, node_key, phone_key, _keep: vec![d1, d2] }
}

impl World {
    pub fn node_pub(&self) -> String {
        self.node_key.public_b64()
    }

    pub fn phone_pub(&self) -> String {
        self.phone_key.public_b64()
    }

    pub fn known_with_paired_phone(&self) -> KnownPeers {
        let mut k = KnownPeers::default();
        k.pair_phone(P_NODE, "手機", &self.phone_pub(), 1).unwrap();
        k
    }
}

pub struct Built {
    pub payload: String,
    pub sig: String,
    pub pending: Pending,
}

impl Built {
    pub fn rid(&self) -> String {
        self.pending.req.rid.clone()
    }
}

pub fn build_with(signer: &DeviceKey, t_sign_pub_for_proof: &str, p_sign_pub_for_proof: &str, now: i64, code: Option<&str>) -> Built {
    let (pending, v1_payload, v1_sig) = new_request(signer, T_NODE, P_NODE, VENDOR, now).unwrap();
    let Some(code) = code else { return Built { payload: v1_payload, sig: v1_sig, pending } };
    let r = &pending.req;
    let parts = pair::ProofParts { t_node: T_NODE, t_sign_pub: t_sign_pub_for_proof, p_node: P_NODE, p_sign_pub: p_sign_pub_for_proof, rid: &r.rid };
    let proof = pair::proof(code, &parts);
    let payload = canon(&[
        ("v", json!(REQ_V2)),
        ("rid", json!(r.rid)),
        ("t_node", json!(r.t_node)),
        ("p_node", json!(r.p_node)),
        ("vendor", json!(r.vendor)),
        ("p_eph_pub", json!(r.p_eph_pub)),
        ("exp", json!(r.exp)),
        ("pair_proof", json!(proof)),
    ]);
    let sig = signer.sign_b64(payload.as_bytes());
    Built { payload, sig, pending }
}

pub fn build(w: &World, now: i64, code: Option<&str>) -> Built {
    build_with(&w.phone_key, &w.node_pub(), &w.phone_pub(), now, code)
}

pub fn tamper(payload: &str, f: impl FnOnce(&mut serde_json::Map<String, Value>)) -> String {
    let mut v: Value = serde_json::from_str(payload).unwrap();
    f(v.as_object_mut().unwrap());
    let pairs: Vec<(String, Value)> = v.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    let refs: Vec<(&str, Value)> = pairs.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    canon(&refs)
}
