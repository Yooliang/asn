use super::*;

const HOW: &str = if cfg!(feature = "gui") { "請重新登入 ASN" } else { "要接回來，在這台執行 asn-bridge login，核准後重新啟動 asn-bridge" };

fn news(before: Option<&str>, now: Option<&str>) -> Option<String> {
    if before == now {
        return None;
    }
    let Some(e) = now else { return Some("又連上 ASN 了".into()) };
    Some(if super::is_tenant_inactive(e) {
        crate::i18n::text("zh-Hant", "device.paused_trouble", &[("why", super::TENANT_INACTIVE_TEXT), ("raw", e)])
    } else if e.contains("HTTP 401") {
        format!("ASN 不認得這台設備的金鑰，可能已經從帳號移除。這台收不到信，夥伴也寄不出信。{HOW}。（{e}）")
    } else {
        format!("連不上 ASN，會一直重試，連上再說一聲。（{e}）")
    })
}

impl Relay {
    pub(crate) fn note_trouble(&self, now: Option<&str>) {
        let mut last = self.trouble.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(line) = news(last.as_deref(), now) {
            elog!("{}", if self.has_caps_source(crate::cloud_node::FILE) { crate::cloud_node::login_with_cloud(&line) } else { line });
            *last = now.map(str::to_string);
        }
    }

    pub fn device_removed(&self) -> bool {
        self.trouble.lock().unwrap_or_else(|p| p.into_inner()).as_deref().is_some_and(super::key_revoked)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _8032_連不上只在開始_換原因_恢復時各說一行() {
        let r = Relay::new("http://127.0.0.1:1".into(), "k".into(), "H".into(), "H-ASN".into());
        let (gone, down) = ("asn_presence HTTP 401 unauthorized", "asn_presence HTTP 503");
        let ((), said) = crate::elog::capture(|| {
            for now in [None, Some(down), Some(down), Some(gone), Some(gone), None, None, Some(gone)] {
                r.note_trouble(now);
            }
        });
        assert_eq!(said.len(), 4, "{said:?}");
        assert!(said[0].starts_with("連不上 ASN") && said[0].contains(down), "{said:?}");
        assert!(said[1].contains("可能已經從帳號移除") && said[1].contains(HOW) && said[1].contains(gone), "{said:?}");
        assert_eq!(said[2], "又連上 ASN 了");
        assert_eq!(said[3], said[1]);
    }

    #[test]
    fn _8211_帳號停用時說停用_恢復後自己接上_不說金鑰被移除() {
        let said = news(None, Some("asn_presence HTTP 401 tenant_inactive")).unwrap();
        assert!(said.starts_with("這個帳號目前停用中。") && said.contains("不用重新登入") && !said.contains("移除") && !said.contains(HOW), "{said}");
    }

    #[tokio::test]
    async fn _8032_在線回報真的會記下來() {
        let (url, _seen) = super::super::tests::fake_server(401);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        r.report_presence("0.1", Duration::from_secs(5)).await;
        assert!(r.trouble.lock().unwrap().as_deref().is_some_and(|e| e.contains("HTTP 401")));
        let (url, _seen) = super::super::tests::fake_server(200);
        let r = Relay { base: url, ..r };
        r.report_presence("0.1", Duration::from_secs(5)).await;
        assert_eq!(*r.trouble.lock().unwrap(), None);
    }
}
