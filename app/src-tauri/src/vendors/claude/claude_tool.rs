use super::{ask_installed, Door, Newest, PLAIN};
use crate::agent_setup::claude_login::{login_state, LoginState, RealCapture};
use crate::agent_tools::status::{login_of, Login};

pub const DOOR: Door = Door { program: "claude", home_bin: Some(&[".local", "bin"]), newest: Some(Newest::Page(crate::claude_install::latest_version)), login, ..PLAIN };

fn login(_: bool) -> Login {
    ask_installed("claude", |exe| login_view(login_state(exe, &RealCapture)))
}

fn login_view(s: LoginState) -> Login {
    login_of(match s { LoginState::In => Some(true), LoginState::Out => Some(false), LoginState::Unknown(_) => None })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::time::Duration;

    #[test]
    fn 登入狀態對照() {
        assert_eq!(login_view(LoginState::In), ("in", 0));
        assert_eq!(login_view(LoginState::Out), ("out", 0));
        assert_eq!(login_view(LoginState::Unknown("x".into())), ("unknown", 0));
    }

    #[test]
    fn claude_登入狀態用偵測到的執行檔_不只認固定位置() {
        use crate::agent_setup::claude_login::{login_state_of, CaptureRunner};
        use std::path::{Path, PathBuf};
        struct Rec(RefCell<Vec<PathBuf>>);
        impl CaptureRunner for Rec {
            fn run(&self, exe: &Path, _args: &[&str], _t: Duration) -> Result<(i32, String), String> {
                self.0.borrow_mut().push(exe.to_path_buf());
                Ok((0, r#"{"loggedIn":true,"authMethod":"claude.ai"}"#.into()))
            }
        }
        let r = Rec(RefCell::new(vec![]));
        let on_path = PathBuf::from("D:/tools/npm/claude.cmd");
        assert_eq!(login_state_of(Some(on_path.clone()), &r), LoginState::In);
        assert_eq!(*r.0.borrow(), vec![on_path], "問的是偵測到的那支，不是 ~/.local/bin/claude.exe");
        assert_eq!(login_state_of(None, &r), LoginState::Out, "找不到執行檔當作還沒登入，也不跑任何指令");
        assert_eq!(r.0.borrow().len(), 1);
    }
}
