//! `periberri-steam`: Opt-in Steamworks `PlatformService` wrapper supporting the
//! `pre_graphics_init` Steam Overlay lifecycle invariant, `GameOverlayActivated` hooks,
//! callback pumping, achievements, Steam Cloud saves, and Auth Session Tickets.

use std::collections::{BTreeMap, VecDeque};
use std::ffi::c_void;
use std::fmt;
use std::slice;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(feature = "steamworks-sdk")]
mod sdk {
    unsafe extern "C" {
        pub fn SteamAPI_Init() -> bool;
        pub fn SteamAPI_Shutdown();
        pub fn SteamAPI_RunCallbacks();
        pub fn SteamAPI_IsSteamRunning() -> bool;
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SteamError {
    NotInitialized,
    SdkInitFailed,
    FileNotFound(String),
    InvalidArgument(&'static str),
}

impl fmt::Display for SteamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SteamError::NotInitialized => write!(f, "Steam platform service is not initialized"),
            SteamError::SdkInitFailed => write!(f, "SteamAPI_Init returned false"),
            SteamError::FileNotFound(name) => write!(f, "cloud file '{}' not found", name),
            SteamError::InvalidArgument(msg) => write!(f, "invalid argument: {}", msg),
        }
    }
}

impl std::error::Error for SteamError {}

/// Record of an unlocked achievement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AchievementRecord {
    pub id: String,
    pub unlocked: bool,
    pub unlock_timestamp_sec: u64,
}

/// Generated authentication session ticket for backend verification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthTicket {
    pub handle: u32,
    pub identity: String,
    pub bytes: Vec<u8>,
}

/// Store-agnostic opt-in platform service trait (Steamworks / EOS / Game Center / No-op).
pub trait PlatformService: Send {
    fn pre_graphics_init(&mut self, app_id: u32) -> Result<(), SteamError>;
    fn is_pre_graphics_init_called(&self) -> bool;
    fn is_initialized(&self) -> bool;
    fn run_callbacks(&mut self) -> u64;
    fn is_overlay_active(&self) -> bool;
    fn unlock_achievement(&mut self, id: &str) -> Result<bool, SteamError>;
    fn is_achievement_unlocked(&self, id: &str) -> bool;
    fn cloud_write(&mut self, name: &str, data: &[u8]) -> Result<(), SteamError>;
    fn cloud_read(&self, name: &str) -> Result<Vec<u8>, SteamError>;
    fn cloud_delete(&mut self, name: &str) -> Result<bool, SteamError>;
    fn get_auth_session_ticket(&mut self, identity: &str) -> Result<AuthTicket, SteamError>;
    fn shutdown(&mut self);
}

/// Clean no-op provider injected when `platforms.steam.enabled` is false (Web, mobile, DRM-free).
#[derive(Debug, Default)]
pub struct NoopPlatformService {
    pre_graphics_called: bool,
    callbacks_run: u64,
}

impl PlatformService for NoopPlatformService {
    fn pre_graphics_init(&mut self, _app_id: u32) -> Result<(), SteamError> {
        self.pre_graphics_called = true;
        Ok(())
    }

    fn is_pre_graphics_init_called(&self) -> bool {
        self.pre_graphics_called
    }

    fn is_initialized(&self) -> bool {
        false
    }

    fn run_callbacks(&mut self) -> u64 {
        self.callbacks_run += 1;
        self.callbacks_run
    }

    fn is_overlay_active(&self) -> bool {
        false
    }

    fn unlock_achievement(&mut self, _id: &str) -> Result<bool, SteamError> {
        Ok(false)
    }

    fn is_achievement_unlocked(&self, _id: &str) -> bool {
        false
    }

    fn cloud_write(&mut self, _name: &str, _data: &[u8]) -> Result<(), SteamError> {
        Ok(())
    }

    fn cloud_read(&self, name: &str) -> Result<Vec<u8>, SteamError> {
        Err(SteamError::FileNotFound(name.to_string()))
    }

    fn cloud_delete(&mut self, _name: &str) -> Result<bool, SteamError> {
        Ok(false)
    }

    fn get_auth_session_ticket(&mut self, identity: &str) -> Result<AuthTicket, SteamError> {
        Ok(AuthTicket {
            handle: 0,
            identity: identity.to_string(),
            bytes: Vec::new(),
        })
    }

    fn shutdown(&mut self) {}
}

type OverlayHook = Box<dyn FnMut(bool) + Send>;

/// Steamworks platform service implementation.
///
/// When compiled with `--features steamworks-sdk`, invokes `SteamAPI_Init`,
/// `SteamAPI_RunCallbacks`, and `SteamAPI_Shutdown`. Without the feature flag,
/// operates as a deterministic local/simulation backend with zero external SDK dependency.
pub struct SteamPlatformService {
    pre_graphics_init_called: bool,
    initialized: bool,
    sdk_linked: bool,
    app_id: u32,
    steam_id: u64,
    overlay_active: bool,
    pending_overlay_events: VecDeque<bool>,
    overlay_hooks: Vec<OverlayHook>,
    callbacks_run_count: u64,
    achievements: BTreeMap<String, AchievementRecord>,
    cloud_files: BTreeMap<String, Vec<u8>>,
    cloud_quota_bytes: u64,
    next_ticket_handle: u32,
    active_tickets: BTreeMap<u32, AuthTicket>,
}

impl Default for SteamPlatformService {
    fn default() -> Self {
        Self::new()
    }
}

impl SteamPlatformService {
    pub fn new() -> Self {
        Self {
            pre_graphics_init_called: false,
            initialized: false,
            sdk_linked: cfg!(feature = "steamworks-sdk"),
            app_id: 0,
            steam_id: 7656_1198_0000_0001,
            overlay_active: false,
            pending_overlay_events: VecDeque::new(),
            overlay_hooks: Vec::new(),
            callbacks_run_count: 0,
            achievements: BTreeMap::new(),
            cloud_files: BTreeMap::new(),
            cloud_quota_bytes: 100 * 1024 * 1024, // 100 MiB default Steam Cloud quota
            next_ticket_handle: 1,
            active_tickets: BTreeMap::new(),
        }
    }

    pub fn is_sdk_linked(&self) -> bool {
        self.sdk_linked
    }

    pub fn app_id(&self) -> u32 {
        self.app_id
    }

    pub fn steam_id(&self) -> u64 {
        self.steam_id
    }

    pub fn callbacks_run_count(&self) -> u64 {
        self.callbacks_run_count
    }

    /// Registers a listener invoked whenever `GameOverlayActivated` fires.
    pub fn on_overlay_activated<F>(&mut self, hook: F)
    where
        F: FnMut(bool) + Send + 'static,
    {
        self.overlay_hooks.push(Box::new(hook));
    }

    /// Queues a `GameOverlayActivated` callback event (delivered on next [`run_callbacks`]).
    pub fn simulate_overlay_activated(&mut self, active: bool) {
        self.pending_overlay_events.push_back(active);
    }

    /// Clears an achievement (primarily for testing / dev console).
    pub fn clear_achievement(&mut self, id: &str) -> bool {
        self.achievements.remove(id).is_some()
    }

    /// Lists all unlocked achievement IDs in deterministic sorted order.
    pub fn list_unlocked_achievements(&self) -> Vec<String> {
        self.achievements
            .values()
            .filter(|a| a.unlocked)
            .map(|a| a.id.clone())
            .collect()
    }

    pub fn cloud_exists(&self, name: &str) -> bool {
        self.cloud_files.contains_key(name)
    }

    pub fn cloud_list(&self) -> Vec<String> {
        self.cloud_files.keys().cloned().collect()
    }

    /// Returns `(used_bytes, total_quota_bytes)`.
    pub fn cloud_quota(&self) -> (u64, u64) {
        let used: u64 = self.cloud_files.values().map(|v| v.len() as u64).sum();
        (used, self.cloud_quota_bytes)
    }

    pub fn cancel_auth_ticket(&mut self, handle: u32) -> bool {
        self.active_tickets.remove(&handle).is_some()
    }
}

impl PlatformService for SteamPlatformService {
    /// MUST be called before window / `wgpu::Instance` / `Surface` creation so Steam Overlay
    /// can hook graphics API swapchain initialization.
    fn pre_graphics_init(&mut self, app_id: u32) -> Result<(), SteamError> {
        self.pre_graphics_init_called = true;
        self.app_id = app_id;

        #[cfg(feature = "steamworks-sdk")]
        {
            let ok = unsafe { sdk::SteamAPI_Init() };
            if !ok {
                return Err(SteamError::SdkInitFailed);
            }
            let _running = unsafe { sdk::SteamAPI_IsSteamRunning() };
        }

        self.initialized = true;
        Ok(())
    }

    fn is_pre_graphics_init_called(&self) -> bool {
        self.pre_graphics_init_called
    }

    fn is_initialized(&self) -> bool {
        self.initialized
    }

    /// Pumps Steamworks callbacks (`SteamAPI_RunCallbacks`) and dispatches overlay events.
    fn run_callbacks(&mut self) -> u64 {
        #[cfg(feature = "steamworks-sdk")]
        if self.initialized {
            unsafe { sdk::SteamAPI_RunCallbacks() };
        }

        while let Some(active) = self.pending_overlay_events.pop_front() {
            self.overlay_active = active;
            for hook in &mut self.overlay_hooks {
                hook(active);
            }
        }

        self.callbacks_run_count += 1;
        self.callbacks_run_count
    }

    fn is_overlay_active(&self) -> bool {
        self.overlay_active
    }

    fn unlock_achievement(&mut self, id: &str) -> Result<bool, SteamError> {
        if !self.initialized {
            return Err(SteamError::NotInitialized);
        }
        if id.is_empty() {
            return Err(SteamError::InvalidArgument("achievement id cannot be empty"));
        }
        if let Some(existing) = self.achievements.get(id) {
            if existing.unlocked {
                return Ok(false);
            }
        }
        let now_sec = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        self.achievements.insert(
            id.to_string(),
            AchievementRecord {
                id: id.to_string(),
                unlocked: true,
                unlock_timestamp_sec: now_sec,
            },
        );
        Ok(true)
    }

    fn is_achievement_unlocked(&self, id: &str) -> bool {
        self.achievements
            .get(id)
            .map(|r| r.unlocked)
            .unwrap_or(false)
    }

    fn cloud_write(&mut self, name: &str, data: &[u8]) -> Result<(), SteamError> {
        if !self.initialized {
            return Err(SteamError::NotInitialized);
        }
        if name.is_empty() {
            return Err(SteamError::InvalidArgument("cloud file name cannot be empty"));
        }
        self.cloud_files.insert(name.to_string(), data.to_vec());
        Ok(())
    }

    fn cloud_read(&self, name: &str) -> Result<Vec<u8>, SteamError> {
        if !self.initialized {
            return Err(SteamError::NotInitialized);
        }
        self.cloud_files
            .get(name)
            .cloned()
            .ok_or_else(|| SteamError::FileNotFound(name.to_string()))
    }

    fn cloud_delete(&mut self, name: &str) -> Result<bool, SteamError> {
        if !self.initialized {
            return Err(SteamError::NotInitialized);
        }
        Ok(self.cloud_files.remove(name).is_some())
    }

    /// Generates a structured Steam Auth Session Ticket (`PLST` header + app_id + steam_id + handle + digest).
    fn get_auth_session_ticket(&mut self, identity: &str) -> Result<AuthTicket, SteamError> {
        if !self.initialized {
            return Err(SteamError::NotInitialized);
        }
        let handle = self.next_ticket_handle;
        self.next_ticket_handle = self.next_ticket_handle.wrapping_add(1).max(1);

        let mut bytes = Vec::with_capacity(32 + identity.len());
        bytes.extend_from_slice(b"PLST");
        bytes.extend_from_slice(&self.app_id.to_le_bytes());
        bytes.extend_from_slice(&self.steam_id.to_le_bytes());
        bytes.extend_from_slice(&handle.to_le_bytes());
        bytes.extend_from_slice(&(identity.len() as u32).to_le_bytes());
        bytes.extend_from_slice(identity.as_bytes());
        let sig = fnv1a_64(&bytes);
        bytes.extend_from_slice(&sig.to_le_bytes());

        let ticket = AuthTicket {
            handle,
            identity: identity.to_string(),
            bytes,
        };
        self.active_tickets.insert(handle, ticket.clone());
        Ok(ticket)
    }

    fn shutdown(&mut self) {
        #[cfg(feature = "steamworks-sdk")]
        if self.initialized {
            unsafe { sdk::SteamAPI_Shutdown() };
        }
        self.initialized = false;
        self.overlay_active = false;
        self.pending_overlay_events.clear();
        self.active_tickets.clear();
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

// --- C-ABI Singleton & Exports ---

fn global_service() -> &'static Mutex<SteamPlatformService> {
    static SERVICE: OnceLock<Mutex<SteamPlatformService>> = OnceLock::new();
    SERVICE.get_or_init(|| Mutex::new(SteamPlatformService::new()))
}

struct SendPtr(*mut c_void);
unsafe impl Send for SendPtr {}

impl SendPtr {
    #[inline]
    fn as_ptr(&self) -> *mut c_void {
        self.0
    }
}

unsafe fn read_utf8<'a>(ptr: *const u8, len: usize) -> Option<&'a str> {
    if ptr.is_null() || len == 0 {
        return None;
    }
    std::str::from_utf8(unsafe { slice::from_raw_parts(ptr, len) }).ok()
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_pre_graphics_init(app_id: u32) -> i32 {
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    match guard.pre_graphics_init(app_id) {
        Ok(()) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_is_pre_graphics_init_called() -> u32 {
    global_service()
        .lock()
        .map(|g| g.is_pre_graphics_init_called() as u32)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_is_initialized() -> u32 {
    global_service()
        .lock()
        .map(|g| g.is_initialized() as u32)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_run_callbacks() -> u64 {
    global_service()
        .lock()
        .map(|mut g| g.run_callbacks())
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_is_overlay_active() -> u32 {
    global_service()
        .lock()
        .map(|g| g.is_overlay_active() as u32)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_simulate_overlay(active: u32) -> i32 {
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    guard.simulate_overlay_activated(active != 0);
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_set_overlay_callback(
    cb: extern "C" fn(u32, *mut c_void),
    user_data: *mut c_void,
) -> i32 {
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    let ptr = SendPtr(user_data);
    guard.on_overlay_activated(move |active| {
        cb(active as u32, ptr.as_ptr());
    });
    0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_steam_unlock_achievement(
    id_ptr: *const u8,
    id_len: usize,
) -> i32 {
    let Some(id) = (unsafe { read_utf8(id_ptr, id_len) }) else {
        return -1;
    };
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    match guard.unlock_achievement(id) {
        Ok(newly_unlocked) => newly_unlocked as i32,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_steam_is_achievement_unlocked(
    id_ptr: *const u8,
    id_len: usize,
) -> i32 {
    let Some(id) = (unsafe { read_utf8(id_ptr, id_len) }) else {
        return -1;
    };
    global_service()
        .lock()
        .map(|g| g.is_achievement_unlocked(id) as i32)
        .unwrap_or(-1)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_steam_cloud_write(
    name_ptr: *const u8,
    name_len: usize,
    data_ptr: *const u8,
    data_len: usize,
) -> i32 {
    let Some(name) = (unsafe { read_utf8(name_ptr, name_len) }) else {
        return -1;
    };
    let data = if data_len == 0 {
        &[]
    } else if data_ptr.is_null() {
        return -1;
    } else {
        unsafe { slice::from_raw_parts(data_ptr, data_len) }
    };
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    match guard.cloud_write(name, data) {
        Ok(()) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_steam_cloud_read(
    name_ptr: *const u8,
    name_len: usize,
    out_buf: *mut u8,
    out_cap: usize,
) -> i64 {
    let Some(name) = (unsafe { read_utf8(name_ptr, name_len) }) else {
        return -1;
    };
    let Ok(guard) = global_service().lock() else {
        return -1;
    };
    let Ok(bytes) = guard.cloud_read(name) else {
        return -2;
    };
    if out_buf.is_null() {
        return bytes.len() as i64;
    }
    if bytes.len() > out_cap {
        return -3;
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, bytes.len()) };
    dst.copy_from_slice(&bytes);
    bytes.len() as i64
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_steam_cloud_delete(
    name_ptr: *const u8,
    name_len: usize,
) -> i32 {
    let Some(name) = (unsafe { read_utf8(name_ptr, name_len) }) else {
        return -1;
    };
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    match guard.cloud_delete(name) {
        Ok(deleted) => deleted as i32,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_steam_get_auth_ticket(
    identity_ptr: *const u8,
    identity_len: usize,
    out_buf: *mut u8,
    out_cap: usize,
) -> i64 {
    let identity = if identity_ptr.is_null() || identity_len == 0 {
        "periberri-backend"
    } else {
        match unsafe { read_utf8(identity_ptr, identity_len) } {
            Some(s) => s,
            None => return -1,
        }
    };
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    let Ok(ticket) = guard.get_auth_session_ticket(identity) else {
        return -2;
    };
    if out_buf.is_null() {
        return ticket.bytes.len() as i64;
    }
    if ticket.bytes.len() > out_cap {
        return -3;
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, ticket.bytes.len()) };
    dst.copy_from_slice(&ticket.bytes);
    ticket.bytes.len() as i64
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_steam_shutdown() -> i32 {
    let Ok(mut guard) = global_service().lock() else {
        return -1;
    };
    guard.shutdown();
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };

    #[test]
    fn steam_service_lifecycle_overlay_achievements_cloud_and_tickets() {
        let mut steam = SteamPlatformService::new();
        assert!(!steam.is_pre_graphics_init_called());
        assert!(!steam.is_initialized());
        assert!(steam.unlock_achievement("CH01_CLEAR").is_err());

        let observed = Arc::new(AtomicBool::new(false));
        let observed_clone = Arc::clone(&observed);
        steam.on_overlay_activated(move |active| {
            observed_clone.store(active, Ordering::SeqCst);
        });

        steam.pre_graphics_init(480).unwrap();
        assert!(steam.is_pre_graphics_init_called());
        assert!(steam.is_initialized());
        assert_eq!(steam.app_id(), 480);

        // Simulate GameOverlayActivated(true) -> delivered on run_callbacks
        steam.simulate_overlay_activated(true);
        assert!(!steam.is_overlay_active());
        assert_eq!(steam.run_callbacks(), 1);
        assert!(steam.is_overlay_active());
        assert!(observed.load(Ordering::SeqCst));

        // Achievements
        assert!(steam.unlock_achievement("CH01_CLEAR").unwrap());
        assert!(!steam.unlock_achievement("CH01_CLEAR").unwrap()); // already unlocked
        assert!(steam.is_achievement_unlocked("CH01_CLEAR"));
        assert_eq!(steam.list_unlocked_achievements(), vec!["CH01_CLEAR"]);

        // Cloud Save bridge
        steam.cloud_write("slot_001.psav", b"PSAV_BYTES").unwrap();
        assert!(steam.cloud_exists("slot_001.psav"));
        assert_eq!(steam.cloud_read("slot_001.psav").unwrap(), b"PSAV_BYTES");
        let (used, total) = steam.cloud_quota();
        assert_eq!(used, 10);
        assert!(total > used);
        assert!(steam.cloud_delete("slot_001.psav").unwrap());

        // Auth Session Ticket
        let ticket = steam.get_auth_session_ticket("game-server").unwrap();
        assert_eq!(&ticket.bytes[0..4], b"PLST");
        assert!(ticket.bytes.len() > 28);
        assert!(steam.cancel_auth_ticket(ticket.handle));

        steam.shutdown();
        assert!(!steam.is_initialized());
    }

    #[test]
    fn noop_provider_behaves_gracefully() {
        let mut noop = NoopPlatformService::default();
        noop.pre_graphics_init(0).unwrap();
        assert!(noop.is_pre_graphics_init_called());
        assert!(!noop.is_initialized());
        assert_eq!(noop.run_callbacks(), 1);
        assert!(!noop.unlock_achievement("ANY").unwrap());
    }

    #[test]
    fn ffi_steam_roundtrip() {
        assert_eq!(periberri_steam_pre_graphics_init(12345), 0);
        assert_eq!(periberri_steam_is_pre_graphics_init_called(), 1);
        assert_eq!(periberri_steam_is_initialized(), 1);

        assert_eq!(periberri_steam_simulate_overlay(1), 0);
        assert!(periberri_steam_run_callbacks() >= 1);
        assert_eq!(periberri_steam_is_overlay_active(), 1);

        let ach = "FIRST_WIN";
        let save_name = "global.psav";
        let save_data = b"GLOBAL_PROFILE_DATA";
        unsafe {
            assert_eq!(periberri_steam_unlock_achievement(ach.as_ptr(), ach.len()), 1);
            assert_eq!(
                periberri_steam_is_achievement_unlocked(ach.as_ptr(), ach.len()),
                1
            );
            assert_eq!(
                periberri_steam_cloud_write(
                    save_name.as_ptr(),
                    save_name.len(),
                    save_data.as_ptr(),
                    save_data.len()
                ),
                0
            );
            let mut buf = [0u8; 64];
            let n = periberri_steam_cloud_read(
                save_name.as_ptr(),
                save_name.len(),
                buf.as_mut_ptr(),
                buf.len(),
            );
            assert_eq!(n as usize, save_data.len());
            assert_eq!(&buf[..save_data.len()], save_data);

            let tlen = periberri_steam_get_auth_ticket(
                std::ptr::null(),
                0,
                buf.as_mut_ptr(),
                buf.len(),
            );
            assert!(tlen > 16);
            assert_eq!(&buf[0..4], b"PLST");
        }

        assert_eq!(periberri_steam_shutdown(), 0);
    }
}
