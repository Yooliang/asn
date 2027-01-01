use serde::Deserialize;

const CATALOG_JSON: &str = include_str!("../../../../shared/agent-tools.catalog.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallKind {
    Manual,
    Verified,
    Npm,
}

#[derive(Debug, Clone)]
pub struct ToolDef {
    pub id: String,
    pub label: String,
    pub binary: String,
    pub engine: String,
    pub install: InstallKind,
    pub login_argv: Vec<String>,
    pub install_blurb: String,
    pub login_blurb: String,
}

#[derive(Debug, Deserialize)]
struct CatalogFile {
    tools: Vec<CatalogTool>,
}

#[derive(Debug, Deserialize)]
struct CatalogTool {
    id: String,
    label: String,
    binary: String,
    engine: String,
    install: CatalogInstall,
    #[serde(rename = "loginCommand")]
    login_command: Vec<String>,
    install_blurb: String,
    login_blurb: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CatalogInstall {
    kind: String,
}

fn parse_install(i: &CatalogInstall) -> InstallKind {
    match i.kind.as_str() {
        "verified" => InstallKind::Verified,
        "npm" => InstallKind::Npm,
        _ => InstallKind::Manual,
    }
}

fn load_tools() -> Vec<ToolDef> {
    let cat: CatalogFile = serde_json::from_str(CATALOG_JSON).expect("agent-tools.catalog.json 必須合法");
    cat.tools
        .into_iter()
        .map(|t| ToolDef {
            install: parse_install(&t.install),
            id: t.id,
            label: t.label,
            binary: t.binary,
            engine: t.engine,
            login_argv: t.login_command,
            install_blurb: t.install_blurb,
            login_blurb: t.login_blurb,
        })
        .collect()
}

static TOOLS: std::sync::OnceLock<Vec<ToolDef>> = std::sync::OnceLock::new();

pub fn tools() -> &'static [ToolDef] {
    TOOLS.get_or_init(load_tools)
}

pub fn tool(id: &str) -> Option<&'static ToolDef> {
    tools().iter().find(|t| t.id == id)
}

fn offered(muse_code: bool) -> Vec<&'static ToolDef> {
    tools().iter().filter(|t| muse_code || t.id != "muse").collect()
}

pub fn offered_tools() -> Vec<&'static ToolDef> {
    offered(crate::launch::profiles::muse_code_wanted())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 清單與_issue23_一致() {
        let ids: Vec<_> = tools().iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["claude", "codex", "agy", "grok", "pi", "mcode", "muse"]);
        assert_eq!(tool("agy").unwrap().binary, "agy");
    }

    #[test]
    fn 沒開_muse_code_的入口_這台不報它_別家照報_3410() {
        let ids = |on: bool| offered(on).iter().map(|t| t.id.as_str()).collect::<Vec<_>>();
        assert_eq!(ids(false), ["claude", "codex", "agy", "grok", "pi", "mcode"]);
        assert_eq!(ids(true), ["claude", "codex", "agy", "grok", "pi", "mcode", "muse"]);
        assert_eq!(offered_tools().iter().any(|t| t.id == "muse"), crate::launch::profiles::muse_code_wanted());
        let def = tool("muse").unwrap();
        assert_eq!((def.binary.as_str(), def.engine.as_str(), def.install), ("muse", "muse-code", InstallKind::Manual));
        assert_eq!(def.login_argv, ["muse", "login"]);
    }

    #[test]
    fn 能一鍵安裝的只有這幾家_其他都是請使用者到官網() {
        let of = |kind| tools().iter().filter(|t| t.install == kind).map(|t| t.id.as_str()).collect::<Vec<_>>();
        assert_eq!(of(InstallKind::Verified), ["claude", "codex", "agy"]);
        assert_eq!(of(InstallKind::Npm), ["grok", "pi", "mcode"]);
        assert!(of(InstallKind::Npm).iter().all(|id| crate::agent_setup::npm_install::of(id).is_some()), "清單寫 npm 的，npm_install.rs 要有它的套件名稱");
    }

    #[test]
    fn 清單裡沒有安裝腳本網址() {
        let v: serde_json::Value = serde_json::from_str(CATALOG_JSON).unwrap();
        for t in v["tools"].as_array().unwrap() {
            let keys: Vec<_> = t["install"].as_object().unwrap().keys().cloned().collect();
            assert_eq!(keys, ["kind"], "{}：install 只能有 kind", t["id"]);
        }
        let low = CATALOG_JSON.to_ascii_lowercase();
        for bad in ["install.ps1", "install.sh", "\"sh\"", "\"ps1\""] {
            assert!(!low.contains(bad), "清單不能再有 {bad}");
        }
    }

    #[test]
    fn 認不得的安裝種類當成請使用者到官網() {
        assert_eq!(parse_install(&CatalogInstall { kind: "native".into() }), InstallKind::Manual);
        assert_eq!(parse_install(&CatalogInstall { kind: "npm".into() }), InstallKind::Npm);
        assert_eq!(parse_install(&CatalogInstall { kind: "".into() }), InstallKind::Manual);
    }
}
