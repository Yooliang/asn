use std::io::Read;

pub(super) const HEADER: &str = "accept-encoding";
pub(super) const ACCEPT: &str = "gzip";
const MAX_TEXT: u64 = 64 << 20;

pub(super) async fn text(res: reqwest::Response) -> Result<String, ()> {
    let packed = res.headers().get("content-encoding").is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(ACCEPT.as_bytes()));
    if !packed {
        return res.text().await.map_err(|_| ());
    }
    unpack(&res.bytes().await.map_err(|_| ())?, MAX_TEXT)
}

pub(super) fn unpack(b: &[u8], max: u64) -> Result<String, ()> {
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(b).take(max + 1).read_to_end(&mut out).map_err(|_| ())?;
    if out.len() as u64 > max {
        return Err(());
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}
