use crate::auth::{default_store, AuthState};
use crate::quota_widget::{phone, Ask};
use crate::relay::Relay;
use crate::{account, datadir, heartbeat, identity};
use jni::objects::{JClass, JObject, JString};
use jni::sys::{jboolean, jint, jlong, jstring, JNI_FALSE};
use jni::JNIEnv;
use std::path::PathBuf;
use std::sync::Once;

const PROCESS_TAIL: &[u8] = b":widget";

fn in_widget_process() -> bool {
    std::fs::read("/proc/self/cmdline").is_ok_and(|line| line.split(|b| *b == 0).next().is_some_and(|name| name.ends_with(PROCESS_TAIL)))
}

fn ready(env: &mut JNIEnv<'_>, context: &JObject<'_>) -> bool {
    static ONCE: Once = Once::new();
    if !in_widget_process() {
        elog!("quota widget: only runs in its own process, skipped");
        return false;
    }
    let (Ok(vm), Ok(kept)) = (env.get_java_vm(), env.new_global_ref(context)) else {
        elog!("quota widget: no JVM");
        return false;
    };
    ONCE.call_once(|| {
        unsafe { ndk_context::initialize_android_context(vm.get_java_vm_pointer().cast(), kept.as_obj().as_raw().cast()) };
        std::mem::forget(kept);
    });
    true
}

fn data_dir() -> PathBuf {
    datadir::startup(&PathBuf::new(), true)
}

fn login() -> AuthState {
    AuthState::new(Box::new(phone::NeverSignsOut(default_store(&data_dir()))))
}

async fn fetch(auth: &AuthState) -> Result<serde_json::Value, String> {
    let id = identity::resolve()?;
    let relay = Relay::new(id.base_url, id.key, id.node, String::new());
    let token = account::signing_token_checked(auth).await.map_err(|why| format!("no credential ({})", why.code()))?;
    relay.acct_roster_signed(Some(&token)).await
}

#[no_mangle]
pub extern "system" fn Java_tw_yooliang_asn_WidgetCore_read(mut env: JNIEnv<'_>, _class: JClass<'_>, context: JObject<'_>, by_hand: jboolean) {
    if !ready(&mut env, &context) {
        return;
    }
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(r) => r,
        Err(e) => return elog!("quota widget: cannot start the background read: {e}"),
    };
    let auth = login();
    runtime.block_on(phone::refresh(&data_dir(), &auth, by_hand != JNI_FALSE, heartbeat::now_ms() as i64, || fetch(&auth)));
}

#[no_mangle]
pub extern "system" fn Java_tw_yooliang_asn_WidgetCore_view(mut env: JNIEnv<'_>, _class: JClass<'_>, context: JObject<'_>, lang: JString<'_>, offset_min: jlong, max_rows: jint) -> jstring {
    if !ready(&mut env, &context) {
        return std::ptr::null_mut();
    }
    let lang: String = env.get_string(&lang).map(Into::into).unwrap_or_default();
    let ask = Ask { now: heartbeat::now_ms() as i64, offset_min, lang: &lang, max_rows: usize::try_from(max_rows).unwrap_or(0) };
    let shown = phone::answer(&data_dir(), &login(), &ask).to_string();
    env.new_string(shown).map_or_else(
        |e| {
            elog!("quota widget: cannot hand over the view: {e}");
            std::ptr::null_mut()
        },
        |s| s.into_raw(),
    )
}
