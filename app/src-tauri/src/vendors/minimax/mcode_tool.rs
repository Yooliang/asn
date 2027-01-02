use super::{Door, Newest, PLAIN};
use crate::agent_tools::status::own_login;

pub const DOOR: Door = Door { program: "mcode", package_managed: true, newest: Some(Newest::Npm), login: |_| own_login("mcode"), ..PLAIN };
