use super::{Door, PLAIN};
use crate::agent_tools::status::own_login;

pub const DOOR: Door = Door { program: "muse", home_bin: Some(&[".local", "bin"]), login: |_| own_login("muse"), ..PLAIN };
