//! iOS backend: loads `UnityFramework.framework` at run time and bridges it to
//! [`crate::bridge::SharedBridge`].
//!
//! # Flow
//!
//! - **Where the framework lives:** `NSBundle.mainBundle().privateFrameworksPath()` is
//!   `<App>.app/Frameworks`, where `UnityFramework.framework` must be embedded. `nsh package
//!   --target ios` (0.10.1) does not embed dynamic frameworks; after packaging, run
//!   `../tool/embed_ios_unity_framework.sh <App.app>` to copy the framework in and sign.
//! - **Loading and embedding:** on the iOS main thread, the backend opens the bundle with
//!   `NSBundle.bundleWithPath`, loads it if needed, asks its principal class for
//!   `getInstance`, calls `setDataBundleId:`, `setExecuteHeader:` with `_mh_execute_header`,
//!   registers a `UnityFrameworkListener`, and calls
//!   `runEmbeddedWithArgc:argv:appLaunchOpts:`. While queued, outbound messages are buffered and
//!   flushed on embed. As on Android, `ensureRuntimeStarted()` alone never embeds Unity (that
//!   would create Unity's window before any play): `showGameSurface()` does.
//! - **Engine → host:** Unity's `CytoidHostNativeBridge.mm` posts the `NSNotificationCenter`
//!   notification [`OUTBOUND_NOTIFICATION`] with `userInfo["json"]` on the main queue for every
//!   envelope, then calls the handler registered through
//!   `void CytoidHostNative_SetMessageHandler(void (*)(const char *))`, resolved with
//!   `dlsym(RTLD_DEFAULT, ...)` when it is exported. Exactly one of the two is installed: the
//!   handler when the setter is exported, else the observer — never both, as the framework
//!   posts the notification either way and every envelope would arrive twice. With the current
//!   framework binary neither C symbol is exported (IL2CPP makes `CytoidHostNative_SendMessage`
//!   local), so the observer is the path that carries the messages. Either way the envelope goes
//!   through [`crate::bridge::with_active`]'s [`SharedBridge::on_inbound`], which reaches the
//!   engine-thread pump and TSX listeners.
//! - **Host → engine:** `UnityEngine.send()` builds a closure the bridge runs on the main thread
//!   with `run_on_main_thread`; it calls UnityFramework's
//!   `sendMessageToGOWithName:functionName:message:` with [`UNITY_BRIDGE_OBJECT`] /
//!   [`UNITY_BRIDGE_METHOD`].
//! - **Surface (T3/T4):** `show_surface` captures the host's key window *before* the runtime
//!   starts (a cold `runEmbeddedWithArgc:` creates Unity's window and makes it key; it is never
//!   taken for the host's), shows and raises Unity's window; `hide_surface` pauses Unity, hides its
//!   window and makes the host window key again.
//!   `unityDidUnload:` calls `on_surface_destroyed`, which synthesizes `session.failed`
//!   `runtime_surface_lost` when a session is active and otherwise resets to unavailable.
//!   Hiding the surface suspends the runtime (`on_suspend`) and showing it resumes it
//!   (`on_resume`), as the Activity callbacks do on Android.
//!
//! # Caveat
//!
//! The current Unity iOS export (`UnityFramework.xcframework`) is device-only: it has no
//! simulator slice, so the iOS Simulator stays on the mock engine.

use std::{
    ffi::{CStr, CString, c_char, c_void},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use objc2::{
    AnyThread, MainThreadMarker, define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, NSObject, NSObjectProtocol},
    sel,
};
use objc2_foundation::{NSBundle, NSNotification, NSNotificationCenter, NSString};
use objc2_ui_kit::{UIApplication, UIScreen, UIWindow, UIWindowLevelNormal, UIWindowScene};

use crate::bridge::{Backend, MainThreadResult, MainThreadTask, SharedBridge};

/// The Unity GameObject carrying the game bridge MonoBehaviour.
pub const UNITY_BRIDGE_OBJECT: &str = "GameBridge";
/// The method on [`UNITY_BRIDGE_OBJECT`] that receives one JSON envelope.
pub const UNITY_BRIDGE_METHOD: &str = "OnBridgeMessage";
/// The notification carrying one envelope in `userInfo["json"]` (fallback path).
pub const OUTBOUND_NOTIFICATION: &str = "CytoidHostNativeOutboundMessage";
/// The framework's data bundle id (the Unity iOS template's default).
pub const DATA_BUNDLE_ID: &str = "com.unity3d.framework";

/// How long an outbound message may wait for UnityFramework to embed before the queue is dropped.
const MESSAGE_QUEUE_TIMEOUT: Duration = Duration::from_secs(30);

/// The initialized backend, reachable from the C callback and the Objective-C observer.
static BACKEND: OnceLock<Arc<IosBackend>> = OnceLock::new();

/// Retains an Objective-C object that is only ever dereferenced inside a
/// `run_on_main_thread` closure. The wrapper exists because UIKit objects are
/// `!Send + !Sync` in `objc2`, while the bridge's [`Backend`] state must be `Send + Sync`.
struct MainThreadRetained<T>(Retained<T>);

// SAFETY: every access to the retained object happens inside the main-thread closures posted
// by the bridge; the mutex only guards the slot. Nothing is sent to another thread.
unsafe impl<T> Send for MainThreadRetained<T> {}
// SAFETY: as above.
unsafe impl<T> Sync for MainThreadRetained<T> {}

/// The state of the iOS Unity runtime shared by the bridge and the Objective-C/C callbacks.
#[derive(Default)]
struct IosBackend {
    /// The framework bundle has been loaded and `getInstance` returned its singleton.
    loaded: AtomicBool,
    /// `runEmbeddedWithArgc:argv:appLaunchOpts:` has run.
    embedded: AtomicBool,
    /// The Unity window is currently presented over the host window.
    presented: AtomicBool,
    /// The host's key window, captured before presenting Unity and restored on hide.
    host_window: Mutex<Option<MainThreadRetained<UIWindow>>>,
    /// Outbound messages queued while UnityFramework has not embedded yet.
    pending: Mutex<Vec<String>>,
    /// When the oldest currently-pending message was queued.
    pending_since: Mutex<Option<Instant>>,
    /// The latest `engine.ready` JSON received from Unity, replayed to a fresh app run.
    cached_ready: Mutex<Option<String>>,
    /// The notification center observer, kept alive while registered.
    observer: Mutex<Option<MainThreadRetained<NSObject>>>,
    /// The `UnityFrameworkListener` registered with Unity, kept alive while registered.
    listener: Mutex<Option<MainThreadRetained<NSObject>>>,
    /// The UnityFramework singleton.
    instance: Mutex<Option<MainThreadRetained<AnyObject>>>,
}

impl IosBackend {
    fn cached_ready(&self) -> Option<String> {
        self.cached_ready.lock().expect("cached ready lock").clone()
    }

    fn instance(&self) -> Option<Retained<AnyObject>> {
        self.instance
            .lock()
            .expect("instance lock")
            .as_ref()
            .map(|entry| entry.0.clone())
    }

    /// Unity's own window, once the framework is loaded (`nil` before, and
    /// after it unloaded). Main thread only.
    fn unity_window(&self) -> Option<Retained<UIWindow>> {
        let instance = self.instance()?;
        // SAFETY: the instance is UnityFramework's singleton; `appController` is its
        // UnityAppController and `window` that controller's UIWindow, read on the main thread.
        unsafe {
            let controller: Option<Retained<AnyObject>> = msg_send![&*instance, appController];
            let controller = controller?;
            msg_send![&*controller, window]
        }
    }
}

/// The initialized backend, or `None` before [`backend_if_available`] succeeded.
fn backend() -> Option<&'static Arc<IosBackend>> {
    BACKEND.get()
}

fn active_backend() -> Arc<IosBackend> {
    BACKEND
        .get()
        .cloned()
        .expect("the iOS backend is registered before its Backend methods run")
}

/// The `UnityFramework.framework` directory inside the app bundle's `Frameworks`.
fn resolve_framework_path() -> Option<PathBuf> {
    let frameworks = NSBundle::mainBundle().privateFrameworksPath()?.to_string();
    let bundle = Path::new(&frameworks).join("UnityFramework.framework");
    if bundle.is_dir() && bundle.join("UnityFramework").is_file() {
        Some(bundle)
    } else {
        None
    }
}

/// The iOS Unity backend, or `None` when `UnityFramework.framework` is not embedded (the mock
/// engine takes over; including the device-only simulator build).
pub fn backend_if_available() -> Option<Arc<dyn Backend>> {
    if let Some(existing) = BACKEND.get() {
        return Some(existing.clone());
    }
    resolve_framework_path()?;
    let backend = Arc::new(IosBackend::default());
    let _ = BACKEND.set(backend.clone());
    Some(backend)
}

/// Whether the bridge is fresh (a new app run before any `engine.ready` was applied).
fn bridge_is_fresh(shared: &SharedBridge) -> bool {
    serde_json::from_str::<serde_json::Value>(&shared.snapshot_json()).is_ok_and(|snapshot| {
        snapshot.get("state").and_then(serde_json::Value::as_str) == Some("starting")
            && snapshot
                .get("generation")
                .and_then(serde_json::Value::as_u64)
                == Some(0)
    })
}

/// Caches `engine.ready` so a fresh app run re-binding to a warm engine can replay it.
fn cache_if_ready(backend: &IosBackend, json: &str) {
    if crate::protocol::Envelope::parse(json)
        .is_some_and(|envelope| envelope.kind == crate::protocol::message_type::ENGINE_READY)
    {
        *backend.cached_ready.lock().expect("cached ready lock") = Some(json.to_owned());
    }
}

/// The legacy exported handler the host registers via `CytoidHostNative_SetMessageHandler`.
extern "C" fn cytoid_host_native_message_handler(json: *const c_char) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if json.is_null() {
            return;
        }
        // SAFETY: Unity passes a NUL-terminated C string valid for the duration of the call.
        let text = match unsafe { CStr::from_ptr(json) }.to_str() {
            Ok(text) => text,
            Err(_) => {
                log::warn!("game core bridge: inbound Unity message is not valid UTF-8");
                return;
            }
        };
        let json = text.to_owned();
        if let Some(backend) = backend() {
            cache_if_ready(backend, &json);
        }
        if crate::bridge::with_active(|shared| shared.on_inbound(&json)).is_none() {
            log::warn!("game core bridge: dropping inbound message because no app run is active");
        }
    }));
}

/// The type of the host's `CytoidHostNative_SetMessageHandler`.
type MessageHandler = extern "C" fn(*const c_char);
/// The type of the host's `CytoidHostNative_SetMessageHandler` function.
type SetMessageHandler = unsafe extern "C" fn(MessageHandler);

/// Registers [`cytoid_host_native_message_handler`] with the host: whether the
/// framework exports the setter and the handler was registered.
fn install_callback() -> bool {
    // SAFETY: dlsym resolves a process symbol.
    let symbol = unsafe {
        libc::dlsym(
            libc::RTLD_DEFAULT,
            c"CytoidHostNative_SetMessageHandler".as_ptr(),
        )
    };
    if symbol.is_null() {
        // Expected with the current UnityFramework binary: IL2CPP makes
        // `CytoidHostNative_SendMessage` a local symbol and the setter is not
        // exported at all, so every envelope arrives through the
        // `CytoidHostNativeOutboundMessage` notification instead.
        log::info!(
            "game core bridge: CytoidHostNative_SetMessageHandler is not exported; engine messages arrive as CytoidHostNativeOutboundMessage notifications"
        );
        return false;
    }
    // SAFETY: the host exports `void CytoidHostNative_SetMessageHandler(void (*)(const char *))`.
    let set_handler: SetMessageHandler = unsafe { std::mem::transmute(symbol) };
    // SAFETY: calls the host's setter with our C callback.
    unsafe {
        set_handler(cytoid_host_native_message_handler);
    }
    true
}

/// Reads `userInfo["json"]` as a string from a notification.
fn notification_json(notification: &NSNotification) -> Option<String> {
    let user_info = notification.userInfo()?;
    let key = NSString::from_str("json");
    let key: &AnyObject = &key;
    let value = user_info.objectForKey(key)?;
    let value = value.downcast::<NSString>().ok()?;
    Some(value.to_string())
}

define_class!(
    /// Notification center observer for the fallback outbound path.
    #[unsafe(super(NSObject))]
    #[name = "CytoidOutboundObserver"]
    struct OutboundObserver;

    unsafe impl NSObjectProtocol for OutboundObserver {}

    impl OutboundObserver {
        #[unsafe(method(cytoidOnNotification:))]
        fn on_notification(&self, notification: &NSNotification) {
            let Some(json) = notification_json(notification) else {
                return;
            };
            if let Some(backend) = backend() {
                cache_if_ready(backend, &json);
            }
            if crate::bridge::with_active(|shared| shared.on_inbound(&json)).is_none() {
                log::warn!("game core bridge: dropping inbound notification because no app run is active");
            }
        }
    }
);

define_class!(
    /// `UnityFrameworkListener` that reports a lost surface when Unity unloads.
    #[unsafe(super(NSObject))]
    #[name = "CytoidUnityFrameworkListener"]
    struct FrameworkListener;

    unsafe impl NSObjectProtocol for FrameworkListener {}

    impl FrameworkListener {
        #[unsafe(method(unityDidUnload:))]
        fn unity_did_unload(&self, _notification: &NSNotification) {
            if let Some(backend) = backend() {
                *backend.instance.lock().expect("instance lock") = None;
                backend.loaded.store(false, Ordering::SeqCst);
                backend.embedded.store(false, Ordering::SeqCst);
                backend.presented.store(false, Ordering::SeqCst);
            }
            crate::bridge::with_active(|shared| {
                shared.on_surface_destroyed();
            });
        }
    }
);

/// Installs the `NSNotificationCenter` fallback observer once.
fn install_observer(backend: &IosBackend) -> Result<(), String> {
    if backend.observer.lock().expect("observer lock").is_some() {
        return Ok(());
    }
    let this = OutboundObserver::alloc().set_ivars(());
    // SAFETY: NSObject's designated initializer.
    let observer: Retained<OutboundObserver> = unsafe { msg_send![super(this), init] };
    let any_observer: &AnyObject = &observer;
    let name = NSString::from_str(OUTBOUND_NOTIFICATION);
    // SAFETY: OutboundObserver implements cytoidOnNotification:, name is an NSString, and the
    // center does not retain the observer, so the backend keeps it alive in `observer`.
    unsafe {
        NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
            any_observer,
            sel!(cytoidOnNotification:),
            Some(&name),
            None,
        );
    }
    *backend.observer.lock().expect("observer lock") =
        Some(MainThreadRetained(observer.into_super()));
    Ok(())
}

/// Registers the `UnityFrameworkListener` with Unity once.
fn register_listener(backend: &IosBackend, instance: &AnyObject) -> Result<(), String> {
    if backend.listener.lock().expect("listener lock").is_some() {
        return Ok(());
    }
    let this = FrameworkListener::alloc().set_ivars(());
    // SAFETY: NSObject's designated initializer.
    let listener: Retained<FrameworkListener> = unsafe { msg_send![super(this), init] };
    let listener = listener.into_super();
    // SAFETY: instance is the UnityFramework singleton; the listener implements unityDidUnload:.
    unsafe {
        let _: () = msg_send![instance, registerFrameworkListener: &*listener];
    }
    *backend.listener.lock().expect("listener lock") = Some(MainThreadRetained(listener));
    Ok(())
}

/// Opens and loads `UnityFramework.framework`, returning its singleton instance.
fn ensure_instance(backend: &IosBackend, framework: &Path) -> Result<Retained<AnyObject>, String> {
    if let Some(instance) = backend.instance() {
        return Ok(instance);
    }
    let path_string = framework.to_string_lossy();
    let path = NSString::from_str(&path_string);
    let bundle = NSBundle::bundleWithPath(&path).ok_or_else(|| {
        format!(
            "cannot open UnityFramework.framework at {}",
            framework.display()
        )
    })?;
    if !bundle.isLoaded() {
        // SAFETY: loads the framework's code and data into the process.
        let loaded = unsafe { bundle.load() };
        if !loaded {
            return Err(format!(
                "could not load UnityFramework.framework at {}",
                framework.display()
            ));
        }
    }
    let principal = bundle.principalClass().ok_or_else(|| {
        format!(
            "UnityFramework.framework at {} has no principal class",
            framework.display()
        )
    })?;
    // SAFETY: UnityFramework's principal class is UnityFramework; +getInstance returns its singleton.
    let instance: Option<Retained<AnyObject>> = unsafe { msg_send![principal, getInstance] };
    let instance = instance.ok_or_else(|| "UnityFramework +getInstance returned nil".to_owned())?;
    *backend.instance.lock().expect("instance lock") = Some(MainThreadRetained(instance.clone()));
    backend.loaded.store(true, Ordering::SeqCst);
    Ok(instance)
}

/// Passes the host executable's Mach-O header to UnityFramework.
fn install_execute_header(instance: &AnyObject) {
    // SAFETY: dlsym resolves a process symbol.
    let header = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"_mh_execute_header".as_ptr()) };
    if header.is_null() {
        log::warn!("game core bridge: _mh_execute_header not found; skipping setExecuteHeader");
        return;
    }
    let header = header as *const c_void;
    // SAFETY: Unity expects the host executable's Mach-O header pointer (exported as
    // `_mh_execute_header`); `objc2`'s `relax-void-encoding` accepts the `const void *` cast.
    unsafe {
        let _: () = msg_send![instance, setExecuteHeader: header];
    }
}

/// Runs `runEmbeddedWithArgc:argv:appLaunchOpts:` with the process arguments.
fn run_embedded(instance: &AnyObject) -> Result<(), String> {
    let args: Vec<CString> = std::env::args()
        .map(|arg| CString::new(arg).map_err(|_| "process argument contains a NUL byte".to_owned()))
        .collect::<Result<_, _>>()?;
    let argc = args.len() as i32;
    let mut argv: Vec<*mut c_char> = args.iter().map(|arg| arg.as_ptr() as *mut c_char).collect();
    argv.push(std::ptr::null_mut());
    let options: Option<&AnyObject> = None;
    // SAFETY: argc/argv describe NUL-terminated process arguments kept alive across the call.
    unsafe {
        let _: () = msg_send![
            instance,
            runEmbeddedWithArgc: argc,
            argv: argv.as_mut_ptr(),
            appLaunchOpts: options
        ];
    }
    Ok(())
}

/// Delivers one JSON envelope to Unity's `GameBridge.OnBridgeMessage`.
fn deliver(instance: &AnyObject, json: &str) -> Result<(), String> {
    let message = CString::new(json).map_err(|_| "message contains a NUL byte".to_owned())?;
    let go = CString::new(UNITY_BRIDGE_OBJECT).expect("UNITY_BRIDGE_OBJECT has no NUL");
    let method = CString::new(UNITY_BRIDGE_METHOD).expect("UNITY_BRIDGE_METHOD has no NUL");
    // SAFETY: `sendMessageToGOWithName:functionName:message:` takes three C strings kept alive
    // across the call.
    unsafe {
        let _: () = msg_send![
            instance,
            sendMessageToGOWithName: go.as_ptr(),
            functionName: method.as_ptr(),
            message: message.as_ptr()
        ];
    }
    Ok(())
}

/// Flushes outbound messages queued before embed.
fn flush_pending(backend: &IosBackend, instance: &AnyObject) -> Result<(), String> {
    let messages = std::mem::take(&mut *backend.pending.lock().expect("pending lock"));
    *backend.pending_since.lock().expect("pending since lock") = None;
    for json in messages {
        deliver(instance, &json)?;
    }
    Ok(())
}

/// Drops the pending queue and reports a timeout when the oldest message has waited over 30 s.
///
/// A timeout is only detected on the next `send` or `start`: the queue lives on the main
/// thread and this crate has no timer dependency to fire independently.
fn expire_pending_if_timed_out(backend: &IosBackend, shared: &SharedBridge) -> bool {
    let since = *backend.pending_since.lock().expect("pending since lock");
    let Some(since) = since else {
        return false;
    };
    if since.elapsed() <= MESSAGE_QUEUE_TIMEOUT {
        return false;
    }
    backend.pending.lock().expect("pending lock").clear();
    *backend.pending_since.lock().expect("pending since lock") = None;
    shared.report_native_send_failure(
        "MessageQueueTimeout",
        "UnityFramework did not embed within 30 s",
    );
    true
}

/// Captures the host's key window (the first foreground scene's key window) before presenting
/// Unity, so `hide_surface` can bring it back. Unity's own window — which exists once the
/// framework is loaded, and is key after a cold embed — is never taken for the host's.
#[allow(deprecated)]
fn capture_host_window(backend: &IosBackend, mtm: MainThreadMarker) {
    let mut slot = backend.host_window.lock().expect("host window lock");
    if slot.is_some() {
        return;
    }
    let unity_window = backend.unity_window();
    let is_unity = |window: &UIWindow| {
        unity_window
            .as_ref()
            .is_some_and(|unity| std::ptr::eq(&**unity, window))
    };
    let app = UIApplication::sharedApplication(mtm);
    let scenes = app.connectedScenes();
    for scene in scenes.iter() {
        let Ok(scene) = scene.downcast::<UIWindowScene>() else {
            continue;
        };
        if let Some(window) = scene.keyWindow()
            && !is_unity(&window)
        {
            *slot = Some(MainThreadRetained(window));
            return;
        }
        if let Some(window) = scene.windows().iter().find(|window| !is_unity(window)) {
            *slot = Some(MainThreadRetained(window));
            return;
        }
    }
    if let Some(window) = app.keyWindow()
        && !is_unity(&window)
    {
        *slot = Some(MainThreadRetained(window));
    }
}

/// Loads, configures and (if needed) embeds the framework, then replays `engine.ready` on a warm
/// re-attach.
fn start_runtime(backend: &Arc<IosBackend>, shared: &Arc<SharedBridge>) -> Result<(), String> {
    let was_embedded = backend.embedded.load(Ordering::SeqCst);
    let _ = expire_pending_if_timed_out(backend, shared);
    let framework = resolve_framework_path().ok_or_else(|| {
        "UnityFramework.framework is not embedded in the app bundle's Frameworks directory"
            .to_owned()
    })?;
    let instance = ensure_instance(backend, &framework)?;
    let bundle_id = CString::new(DATA_BUNDLE_ID).expect("DATA_BUNDLE_ID has no NUL");
    // SAFETY: setDataBundleId: takes a C string; the CString lives across the call.
    unsafe {
        let _: () = msg_send![&*instance, setDataBundleId: bundle_id.as_ptr()];
    }
    install_execute_header(&instance);
    if !was_embedded {
        register_listener(backend, &instance)?;
        run_embedded(&instance)?;
    }
    // The C handler or the notification observer, never both: with the handler
    // registered, `CytoidHostNativeBridge.mm` still posts the notification for
    // every envelope before calling it, and each envelope would arrive twice.
    if !install_callback() {
        install_observer(backend)?;
    }
    if !was_embedded {
        backend.embedded.store(true, Ordering::SeqCst);
        flush_pending(backend, &instance)?;
    }
    if was_embedded
        && bridge_is_fresh(shared)
        && let Some(ready) = backend.cached_ready()
    {
        shared.on_inbound(&ready);
    }
    Ok(())
}

impl Backend for IosBackend {
    fn start(&self, shared: &Arc<SharedBridge>) -> MainThreadResult {
        // As `AndroidBackend::start`: never embed Unity here. `runEmbeddedWithArgc:`
        // creates Unity's window and makes it key before any play, and the
        // host's window captured afterwards for the hide would be Unity's
        // own. A warm-resident engine that a fresh app run re-bound to gets
        // its cached `engine.ready` replayed.
        let shared = shared.clone();
        Box::new(move || {
            let backend = active_backend();
            if backend.embedded.load(Ordering::SeqCst)
                && bridge_is_fresh(&shared)
                && let Some(ready) = backend.cached_ready()
            {
                shared.on_inbound(&ready);
            }
            Ok(())
        })
    }

    #[allow(deprecated)]
    fn show_surface(&self, shared: &Arc<SharedBridge>) -> MainThreadResult {
        let shared = shared.clone();
        Box::new(move || {
            let backend = active_backend();
            let mtm = MainThreadMarker::new()
                .ok_or_else(|| "show_surface ran off the iOS main thread".to_owned())?;
            // Before the runtime starts: a cold start creates Unity's window
            // and makes it key, and that window must never be what
            // `hide_surface` brings back as the host's.
            capture_host_window(&backend, mtm);
            start_runtime(&backend, &shared)?;
            let Some(instance) = backend.instance() else {
                return Err("UnityFramework is not loaded".to_owned());
            };
            // SAFETY: UIKit calls on the main thread; the window belongs to Unity's app controller.
            unsafe {
                let _: () = msg_send![&*instance, showUnityWindow];
                let _: () = msg_send![&*instance, pause: false];
                let controller: Option<Retained<AnyObject>> = msg_send![&*instance, appController];
                let Some(controller) = controller else {
                    return Err("UnityFramework has no app controller".to_owned());
                };
                let window: Option<Retained<UIWindow>> = msg_send![&*controller, window];
                let Some(window) = window else {
                    return Err("UnityFramework has no window".to_owned());
                };
                let bounds = UIScreen::mainScreen(mtm).bounds();
                window.setFrame(bounds);
                window.setWindowLevel(UIWindowLevelNormal + 1.0);
                window.setHidden(false);
                window.setUserInteractionEnabled(true);
                window.makeKeyAndVisible();
            }
            backend.presented.store(true, Ordering::SeqCst);
            // T3: showing the surface resumes a hidden runtime (as the Unity
            // Activity's `onActivityResumed` does on Android).
            shared.on_resume();
            Ok(())
        })
    }

    fn hide_surface(&self, shared: &Arc<SharedBridge>) -> MainThreadTask {
        let shared = shared.clone();
        Box::new(move || {
            let backend = active_backend();
            if !backend.presented.swap(false, Ordering::SeqCst) {
                return;
            }
            let Some(instance) = backend.instance() else {
                shared.report_native_send_failure(
                    "UnityFrameworkUnavailable",
                    "UnityFramework is not loaded",
                );
                return;
            };
            // SAFETY: pause and hide Unity's window, then restore the host window on the main thread.
            unsafe {
                let _: () = msg_send![&*instance, pause: true];
                let controller: Option<Retained<AnyObject>> = msg_send![&*instance, appController];
                if let Some(controller) = controller {
                    let window: Option<Retained<UIWindow>> = msg_send![&*controller, window];
                    if let Some(window) = window {
                        window.setHidden(true);
                        window.setUserInteractionEnabled(false);
                    }
                }
            }
            if let Some(host) = backend
                .host_window
                .lock()
                .expect("host window lock")
                .as_ref()
            {
                // SAFETY: makeKeyAndVisible on the host window captured on the main thread.
                unsafe {
                    let _: () = msg_send![&*host.0, makeKeyAndVisible];
                }
            }
            // T3: hiding the surface suspends the runtime (as the Unity
            // Activity's `onActivityPaused` does on Android).
            shared.on_suspend();
        })
    }

    fn send(&self, shared: &Arc<SharedBridge>, json: String) -> MainThreadTask {
        let shared = shared.clone();
        Box::new(move || {
            let backend = active_backend();
            if expire_pending_if_timed_out(&backend, &shared) {
                return;
            }
            if backend.embedded.load(Ordering::SeqCst) {
                match backend.instance() {
                    Some(instance) => {
                        if let Err(message) = deliver(&instance, &json) {
                            shared
                                .report_native_send_failure("UnityFrameworkUnavailable", &message);
                        }
                    }
                    None => shared.report_native_send_failure(
                        "UnityFrameworkUnavailable",
                        "UnityFramework is not initialised",
                    ),
                }
                return;
            }
            let mut pending = backend.pending.lock().expect("pending lock");
            if pending.is_empty() {
                *backend.pending_since.lock().expect("pending since lock") = Some(Instant::now());
            }
            pending.push(json);
        })
    }
}
