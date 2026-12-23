//! Android backend: JNI glue to the Unity player AAR (`me.tigerhix.cytoid.CytoidPluginActivity`,
//! `com.unity3d.player.UnityPlayer`) and the bridge between it and [`crate::bridge::SharedBridge`].
//!
//! # Flow
//!
//! - **Engine → host:** Unity's C# `NativeBridgeMessenger` calls
//!   `UnityHostCallback.onMessage(json)`; `UnityHostCallback.nativeOnMessage` enters
//!   [`Java_org_cytoid_gamecore_UnityHostCallback_nativeOnMessage`] on the Unity thread, which
//!   parses and caches `engine.ready` and hands the JSON to [`crate::bridge::with_active`]'s
//!   [`SharedBridge::on_inbound`] from any thread. `on_inbound` pushes to the bridge inbox, whose
//!   waker wakes the engine thread; the pump task on the engine thread posts envelopes to the TSX
//!   listeners.
//! - **Host → engine:** TSX `UnityEngine.send()` calls [`Backend::send`], which builds a closure
//!   the bridge runs on the Android main thread with `run_on_main_thread`. The closure calls
//!   `UnityAndroidHost.sendToUnity("GameBridge", "OnBridgeMessage", json)` through JNI, which
//!   reflects into `com.unity3d.player.UnityPlayer.UnitySendMessage`. A Java exception never
//!   escapes; it is described as `SimpleName: first line` and routed through
//!   [`SharedBridge::report_native_send_failure`].
//! - **Lifecycle (T3/T4):** `UnityAndroidHost.registerLifecycle(Application)` installs
//!   `Application.ActivityLifecycleCallbacks`; callbacks for `CytoidPluginActivity` call the four
//!   `UnityAndroidHost.nativeOnUnityActivity*` natives, which drive `on_suspend`, `on_resume` and
//!   `on_surface_destroyed` (the latter synthesizes `session.failed` `runtime_surface_lost` when a
//!   session is active and otherwise resets to unavailable). `instance_count` mirrors the Kotlin
//!   plugin's `unityActivityInstanceCount` leak detector and must stay 0 or 1.
//!
//! # Device caveats
//!
//! - The prebuilt `cytoid-unity-core.aar` ships `jni/arm64-v8a` only. nsh 0.10.1 stops a build
//!   for "native libraries that leave out an ABI the package has", so the app must be packaged for
//!   `arm64-v8a` only (or Unity re-exported with more ABIs).
//! - The Unity Activity is landscape-only (`android:screenOrientation="landscape"` in the
//!   sanitized manifest written by `tool/prepare_android_artifacts.sh`).
//! - The Unity Activity is warm-resident: launching uses
//!   `FLAG_ACTIVITY_REORDER_TO_FRONT | FLAG_ACTIVITY_SINGLE_TOP`, returning to the host uses the
//!   same flags, and the Unity Activity is never `finish()`-ed, so the IL2CPP/GL state survives
//!   across sessions. A fresh app run re-binding to a warm engine replays the cached `engine.ready`.

use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicI32, Ordering},
};

use jni::{
    JNIEnv,
    objects::{GlobalRef, JClass, JObject, JString, JValue},
};
use serde_json::Value;

use crate::bridge::{Backend, MainThreadResult, MainThreadTask, SharedBridge};

/// The Java class of the host helpers (resolved through the application's class loader).
pub const HOST_CLASS: &str = "org.cytoid.gamecore.UnityAndroidHost";
/// The Cytoid Unity Activity class in the Unity AARs.
#[allow(dead_code)] // kept as the public contract; mirrored by UnityAndroidHost.java
pub const UNITY_ACTIVITY: &str = "me.tigerhix.cytoid.CytoidPluginActivity";
/// The Unity GameObject carrying the game bridge MonoBehaviour.
pub const UNITY_BRIDGE_OBJECT: &str = "GameBridge";
/// The method on [`UNITY_BRIDGE_OBJECT`] that receives one JSON envelope.
pub const UNITY_BRIDGE_METHOD: &str = "OnBridgeMessage";

/// The checked-in wording for a missing foreground Activity.
const NO_ACTIVITY: &str = "no activity in front to launch Unity from";

/// The initialized backend, reachable from the JNI entrypoints.
static BACKEND: OnceLock<Arc<AndroidBackend>> = OnceLock::new();

/// The state of the Android Unity runtime shared by the bridge and the JNI callbacks.
struct AndroidBackend {
    /// The application class loader's `Class` for [`HOST_CLASS`], resolved once.
    host_class: Mutex<Option<GlobalRef>>,
    /// The live `CytoidPluginActivity` global reference, if it exists.
    exclusive_activity: Mutex<Option<GlobalRef>>,
    /// Live Unity Activity count (the warm-resident leak detector).
    instance_count: AtomicI32,
    /// The latest `engine.ready` JSON received from Unity, replayed to a fresh app run.
    cached_ready: Mutex<Option<String>>,
}

impl AndroidBackend {
    fn new(host_class: GlobalRef) -> Self {
        Self {
            host_class: Mutex::new(Some(host_class)),
            exclusive_activity: Mutex::new(None),
            instance_count: AtomicI32::new(0),
            cached_ready: Mutex::new(None),
        }
    }

    fn cached_ready(&self) -> Option<String> {
        self.cached_ready.lock().expect("cached ready lock").clone()
    }

    fn set_cached_ready(&self, json: String) {
        *self.cached_ready.lock().expect("cached ready lock") = Some(json);
    }

    fn has_exclusive_activity(&self) -> bool {
        self.exclusive_activity
            .lock()
            .expect("exclusive activity lock")
            .is_some()
    }
}

/// The initialized backend, or `None` before [`backend_if_available`] succeeded.
fn backend() -> Option<&'static Arc<AndroidBackend>> {
    BACKEND.get()
}

/// The initialized backend; `Backend` methods only run after registration.
fn active_backend() -> Arc<AndroidBackend> {
    BACKEND
        .get()
        .cloned()
        .expect("the Android backend is registered before its Backend methods run")
}

/// A Java exception (or JNI failure) described without a stack trace.
#[derive(Debug, Clone)]
struct JavaFailure {
    /// The exception class's simple name (or `JNI` for a non-Java JNI failure).
    type_name: String,
    /// The first line of the exception message, trimmed, possibly empty.
    first_line: String,
}

impl JavaFailure {
    /// `SimpleName: first line`, or just the simple name when the message is empty.
    fn describe(&self) -> String {
        if self.first_line.is_empty() {
            self.type_name.clone()
        } else {
            format!("{}: {}", self.type_name, self.first_line)
        }
    }
}

/// Runs `f` with `with_env`'s JNI environment, turning a Java exception into a described
/// [`JavaFailure`] after clearing it, and any other JNI error into a message.
fn with_java<R>(
    f: impl FnOnce(&mut JNIEnv<'_>) -> jni::errors::Result<R>,
) -> Result<R, JavaFailure> {
    match nsh::with_env(|env| match f(env) {
        Ok(value) => Ok(Ok(value)),
        Err(error) => Ok(Err(java_failure(env, error))),
    }) {
        Ok(inner) => inner,
        Err(error) => Err(JavaFailure {
            type_name: "JNI".to_owned(),
            first_line: error.to_string(),
        }),
    }
}

/// Describes the pending Java exception as simple class name and first message line, clearing it.
fn java_failure(env: &mut JNIEnv<'_>, error: jni::errors::Error) -> JavaFailure {
    if env.exception_check().unwrap_or(false) {
        let (type_name, first_line) = describe_pending_exception(env);
        return JavaFailure {
            type_name,
            first_line,
        };
    }
    JavaFailure {
        type_name: "JNI".to_owned(),
        first_line: error.to_string(),
    }
}

/// Reads the pending Java exception's simple class name and the first line of its message,
/// clearing the pending exception so subsequent JNI calls work.
fn describe_pending_exception(env: &mut JNIEnv<'_>) -> (String, String) {
    let described = (|| -> jni::errors::Result<(String, String)> {
        let exc = env.exception_occurred()?;
        env.exception_clear()?;
        let class = env
            .call_method(&exc, "getClass", "()Ljava/lang/Class;", &[])?
            .l()?;
        let simple = env
            .call_method(&class, "getSimpleName", "()Ljava/lang/String;", &[])?
            .l()?;
        let name: String = if simple.is_null() {
            String::new()
        } else {
            env.get_string(&JString::from(simple))?.into()
        };
        let message = env
            .call_method(&exc, "getMessage", "()Ljava/lang/String;", &[])?
            .l()?;
        let message = if message.is_null() {
            String::new()
        } else {
            let text: String = env.get_string(&JString::from(message))?.into();
            text.lines().next().unwrap_or("").trim().to_owned()
        };
        Ok((name, message))
    })();
    match described {
        Ok((name, message)) => {
            let name = if name.is_empty() {
                "Throwable".to_owned()
            } else {
                name
            };
            (name, message)
        }
        Err(error) => {
            let _ = env.exception_clear();
            ("JNI".to_owned(), error.to_string())
        }
    }
}

/// Whether the bridge is fresh (a new app run before any `engine.ready` was applied).
fn bridge_is_fresh(shared: &SharedBridge) -> bool {
    serde_json::from_str::<Value>(&shared.snapshot_json()).is_ok_and(|snapshot| {
        snapshot.get("state").and_then(Value::as_str) == Some("starting")
            && snapshot.get("generation").and_then(Value::as_u64) == Some(0)
    })
}

/// The Android Unity backend, or `None` when the Unity classes are not available (the mock
/// engine takes over). Called once by `bridge::platform::probe()` on the engine thread.
pub fn backend_if_available() -> Option<Arc<dyn Backend>> {
    if let Some(existing) = BACKEND.get() {
        return Some(existing.clone());
    }
    let initialized = nsh::with_env(init_backend);
    match initialized {
        Ok(Some(backend)) => {
            let backend = Arc::new(backend);
            let _ = BACKEND.set(backend.clone());
            Some(backend)
        }
        Ok(None) => {
            log::info!(
                "game core bridge: Unity Android classes are not available; using the mock engine"
            );
            None
        }
        Err(error) => {
            log::warn!("game core bridge: Android Unity probe failed: {error}");
            None
        }
    }
}

/// Resolves the host class through the application's class loader, checks
/// `UnityAndroidHost.isUnityAvailable()`, and registers the Activity lifecycle callbacks once.
fn init_backend(env: &mut JNIEnv<'_>) -> jni::errors::Result<Option<AndroidBackend>> {
    // (a) The application Context from ndk-context. nsh sets it once to a global reference
    // that lives as long as the process; never call initialize_android_context ourselves.
    let ndk_context = ndk_context::android_context();
    // SAFETY: `context()` is the process-lifetime global reference nsh installed.
    let context_obj = unsafe { JObject::from_raw(ndk_context.context().cast()) };
    let app = env
        .call_method(
            &context_obj,
            "getApplicationContext",
            "()Landroid/content/Context;",
            &[],
        )?
        .l()?;
    if app.is_null() {
        return Ok(None);
    }

    // (b) Resolve UnityAndroidHost through the application's class loader. A Rust-started
    // thread's FindClass only sees system classes; the app's classes come from this loader.
    let loader = env
        .call_method(&app, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
        .l()?;
    let class_name = env.new_string(HOST_CLASS)?;
    let host_class_obj = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&class_name)],
        )?
        .l()?;
    if host_class_obj.is_null() {
        return Ok(None);
    }
    let host_class = env.new_global_ref(&host_class_obj)?;

    // (c) Probe Unity availability; a Java exception means unavailable, not a failure.
    let available = match env.call_static_method(&host_class, "isUnityAvailable", "()Z", &[]) {
        Ok(value) => value.z().unwrap_or(false),
        Err(jni::errors::Error::JavaException) => {
            let _ = env.exception_clear();
            false
        }
        Err(error) => return Err(error),
    };
    if !available {
        return Ok(None);
    }

    // (d) Register lifecycle callbacks once on the Application.
    env.call_static_method(
        &host_class,
        "registerLifecycle",
        "(Landroid/app/Application;)V",
        &[JValue::Object(&app)],
    )?;

    // (e) Ready.
    Ok(Some(AndroidBackend::new(host_class)))
}

/// Launches (or re-focuses) the Unity Activity from the foreground host Activity.
fn launch_unity() -> Result<(), String> {
    let host = match with_java(nsh::presenting_activity) {
        Ok(Some(host)) => host,
        Ok(None) => return Err(NO_ACTIVITY.to_owned()),
        Err(error) => return Err(error.describe()),
    };
    let backend = active_backend();
    let result = with_java(|env| {
        let guard = backend.host_class.lock().expect("host class lock");
        let Some(class) = guard.as_ref() else {
            return Err(jni::errors::Error::NullPtr("host class"));
        };
        env.call_static_method(
            class,
            "launchUnityActivity",
            "(Landroid/app/Activity;)V",
            &[JValue::Object(host.as_obj())],
        )?;
        Ok(())
    });
    result.map_err(|error| error.describe())
}

/// Launches Unity and, when it is already warm-resident and the bridge is fresh, replays the
/// cached `engine.ready` so the new app run becomes ready without a Unity reboot.
fn launch_and_reattach(shared: &SharedBridge) -> Result<(), String> {
    launch_unity()?;
    let backend = active_backend();
    if backend.has_exclusive_activity()
        && bridge_is_fresh(shared)
        && let Some(ready) = backend.cached_ready()
    {
        shared.on_inbound(&ready);
    }
    Ok(())
}

/// Copies a bundled asset directory into the app cache through
/// `UnityAndroidHost.extractAssetDirectory` and returns its `file://` VFS root URI.
pub fn materialize_asset_dir(asset_prefix: &str, dest_subdir: &str) -> Result<String, String> {
    let result = with_java(|env| {
        let ndk_context = ndk_context::android_context();
        // SAFETY: `context()` is the process-lifetime global reference nsh installed.
        let context_obj = unsafe { JObject::from_raw(ndk_context.context().cast()) };
        let app = env
            .call_method(
                &context_obj,
                "getApplicationContext",
                "()Landroid/content/Context;",
                &[],
            )?
            .l()?;
        if app.is_null() {
            return Err(jni::errors::Error::NullPtr("application context"));
        }
        let loader = env
            .call_method(&app, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
            .l()?;
        let class_name = env.new_string(HOST_CLASS)?;
        let host_class = env
            .call_method(
                &loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&class_name)],
            )?
            .l()?;
        if host_class.is_null() {
            return Err(jni::errors::Error::NullPtr("host class"));
        }
        let host_class = JClass::from(host_class);
        let prefix = env.new_string(asset_prefix)?;
        let subdir = env.new_string(dest_subdir)?;
        let uri = env
            .call_static_method(
                &host_class,
                "extractAssetDirectory",
                "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[
                    JValue::Object(&app),
                    JValue::Object(&prefix),
                    JValue::Object(&subdir),
                ],
            )?
            .l()?;
        if uri.is_null() {
            return Err(jni::errors::Error::NullPtr("extractAssetDirectory result"));
        }
        let uri: String = env.get_string(&JString::from(uri))?.into();
        Ok(uri)
    });
    result.map_err(|failure| failure.describe())
}

impl Backend for AndroidBackend {
    fn start(&self, shared: &Arc<SharedBridge>) -> MainThreadResult {
        // Mirror Flutter's CytoidGameCoreBridge.ensureRuntimeStarted(): never
        // launch/surface CytoidPluginActivity until showGameSurface(), or the
        // empty Unity Activity hijacks the foreground at app startup. If Unity
        // is already warm-resident, silently replay cached engine.ready.
        let shared = shared.clone();
        Box::new(move || {
            let backend = active_backend();
            if backend.has_exclusive_activity()
                && bridge_is_fresh(&shared)
                && let Some(ready) = backend.cached_ready()
            {
                shared.on_inbound(&ready);
            }
            Ok(())
        })
    }

    fn show_surface(&self, shared: &Arc<SharedBridge>) -> MainThreadResult {
        let shared = shared.clone();
        Box::new(move || launch_and_reattach(&shared))
    }

    fn hide_surface(&self, shared: &Arc<SharedBridge>) -> MainThreadTask {
        let shared = shared.clone();
        Box::new(move || {
            let backend = active_backend();
            if !backend.has_exclusive_activity() {
                return;
            }
            let host = match with_java(nsh::presenting_activity) {
                Ok(Some(host)) => host,
                // No host Activity in front (the app is in the background):
                // nothing to bring back, and no failure either.
                Ok(None) => return,
                Err(error) => {
                    shared.report_native_send_failure(&error.type_name, &error.first_line);
                    return;
                }
            };
            let result = with_java(|env| {
                let guard = backend.host_class.lock().expect("host class lock");
                let Some(class) = guard.as_ref() else {
                    return Err(jni::errors::Error::NullPtr("host class"));
                };
                env.call_static_method(
                    class,
                    "returnToHostActivity",
                    "(Landroid/app/Activity;)V",
                    &[JValue::Object(host.as_obj())],
                )?;
                Ok(())
            });
            if let Err(error) = result {
                shared.report_native_send_failure(&error.type_name, &error.first_line);
            }
        })
    }

    fn send(&self, shared: &Arc<SharedBridge>, json: String) -> MainThreadTask {
        let shared = shared.clone();
        Box::new(move || {
            let backend = active_backend();
            let result = with_java(|env| {
                let guard = backend.host_class.lock().expect("host class lock");
                let Some(class) = guard.as_ref() else {
                    return Err(jni::errors::Error::NullPtr("host class"));
                };
                let game_object = env.new_string(UNITY_BRIDGE_OBJECT)?;
                let method = env.new_string(UNITY_BRIDGE_METHOD)?;
                let message = env.new_string(&json)?;
                env.call_static_method(
                    class,
                    "sendToUnity",
                    "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                    &[
                        JValue::Object(&game_object),
                        JValue::Object(&method),
                        JValue::Object(&message),
                    ],
                )?;
                Ok(())
            });
            if let Err(error) = result {
                shared.report_native_send_failure(&error.type_name, &error.first_line);
            }
        })
    }
}

/// Unity's `UnityHostCallback.onMessage(json)` entry point, on the Unity thread.
#[unsafe(no_mangle)]
#[allow(non_snake_case)]
pub extern "system" fn Java_org_cytoid_gamecore_UnityHostCallback_nativeOnMessage(
    mut env: JNIEnv<'_>,
    _class: JClass<'_>,
    json: JString<'_>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let json: String = match env.get_string(&json) {
            Ok(value) => value.into(),
            Err(error) => {
                let _ = env.exception_clear();
                log::warn!("game core bridge: cannot read inbound Unity message: {error}");
                return;
            }
        };
        if crate::protocol::Envelope::parse(&json)
            .is_some_and(|envelope| envelope.kind == crate::protocol::message_type::ENGINE_READY)
            && let Some(backend) = backend()
        {
            backend.set_cached_ready(json.clone());
        }
        if crate::bridge::with_active(|shared| shared.on_inbound(&json)).is_none() {
            log::warn!("game core bridge: dropping inbound message because no app run is active");
        }
    }));
}

/// `CytoidPluginActivity` was created: remember it and bump the live-instance counter.
#[unsafe(no_mangle)]
#[allow(non_snake_case)]
pub extern "system" fn Java_org_cytoid_gamecore_UnityAndroidHost_nativeOnUnityActivityCreated(
    env: JNIEnv<'_>,
    _class: JClass<'_>,
    activity: JObject<'_>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let global = match env.new_global_ref(&activity) {
            Ok(global) => global,
            Err(error) => {
                let _ = env.exception_clear();
                log::warn!("game core bridge: cannot retain the Unity activity: {error}");
                return;
            }
        };
        let Some(backend) = backend() else {
            return;
        };
        *backend
            .exclusive_activity
            .lock()
            .expect("exclusive activity lock") = Some(global);
        let count = backend.instance_count.fetch_add(1, Ordering::SeqCst) + 1;
        log::info!("game core bridge: Unity activity created ({count} live)");
        if count > 1 {
            log::warn!(
                "game core bridge: more than one Unity activity is alive ({count}); the warm-resident policy expects 0 or 1"
            );
        }
    }));
}

/// `CytoidPluginActivity` was paused: suspend the runtime state machine.
#[unsafe(no_mangle)]
#[allow(non_snake_case)]
pub extern "system" fn Java_org_cytoid_gamecore_UnityAndroidHost_nativeOnUnityActivityPaused(
    _env: JNIEnv<'_>,
    _class: JClass<'_>,
    _activity: JObject<'_>,
) {
    let _ = std::panic::catch_unwind(|| {
        crate::bridge::with_active(|shared| shared.on_suspend());
    });
}

/// `CytoidPluginActivity` was resumed: resume the runtime state machine.
#[unsafe(no_mangle)]
#[allow(non_snake_case)]
pub extern "system" fn Java_org_cytoid_gamecore_UnityAndroidHost_nativeOnUnityActivityResumed(
    _env: JNIEnv<'_>,
    _class: JClass<'_>,
    _activity: JObject<'_>,
) {
    let _ = std::panic::catch_unwind(|| {
        crate::bridge::with_active(|shared| shared.on_resume());
    });
}

/// `CytoidPluginActivity` was destroyed: if it is the live one, clear it and report a lost surface.
#[unsafe(no_mangle)]
#[allow(non_snake_case)]
pub extern "system" fn Java_org_cytoid_gamecore_UnityAndroidHost_nativeOnUnityActivityDestroyed(
    env: JNIEnv<'_>,
    _class: JClass<'_>,
    activity: JObject<'_>,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let Some(backend) = backend() else {
            return;
        };
        let mut guard = backend
            .exclusive_activity
            .lock()
            .expect("exclusive activity lock");
        let same = match guard.as_ref() {
            Some(stored) => env.is_same_object(stored, &activity).unwrap_or(false),
            None => false,
        };
        if !same {
            return;
        }
        *guard = None;
        drop(guard);
        backend.instance_count.fetch_sub(1, Ordering::SeqCst);
        log::info!("game core bridge: Unity activity destroyed");
        crate::bridge::with_active(|shared| {
            shared.on_surface_destroyed();
        });
    }));
}
