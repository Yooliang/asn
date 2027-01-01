const LANG: &str = "zh-Hant";

#[derive(Debug, PartialEq, Eq, Default, Clone)]
pub struct LoginOpts {
    pub url: Option<String>,
    pub home: Option<String>,
    pub cloud: bool,
    pub name: Option<String>,
    pub no_wait: bool,
}

pub(super) fn parse<'a>(mut it: impl Iterator<Item = &'a String>) -> Result<LoginOpts, String> {
    let mut o = LoginOpts::default();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--url" => o.url = Some(it.next().ok_or("--url 後面要接網址")?.clone()),
            "--home" => o.home = Some(it.next().ok_or("--home 後面要接資料夾")?.clone()),
            "--cloud" => o.cloud = true,
            "--no-wait" => o.no_wait = true,
            "--name" => o.name = Some(crate::cloud_node::name(it.next().map_or("", String::as_str))?),
            other => return Err(format!("不認得的參數：{other}")),
        }
    }
    if o.name.is_some() && !o.cloud {
        return Err(crate::i18n::text(LANG, "headless.name_needs_cloud", &[]));
    }
    if o.no_wait && !o.cloud {
        return Err(crate::i18n::text(LANG, "headless.no_wait_needs_cloud", &[]));
    }
    Ok(o)
}
