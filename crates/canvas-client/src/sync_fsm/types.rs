//! Wire types (config, explicit phase enum, events, and host side-effect commands) for [`SyncTransportFsm`].

use serde::{Deserialize, Serialize};

const DEFAULT_INITIAL_BACKOFF_MS: u64 = 500;
const DEFAULT_MAX_BACKOFF_MS: u64 = 8_000;
const DEFAULT_PERSIST_DEBOUNCE_MS: u64 = 2_000;
const MIN_BACKOFF_MS: u64 = 10;

/// Immutable configuration supplied when constructing a [`super::SyncTransportFsm`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SyncTransportConfig {
    pub is_guest: bool,
    pub can_hydrate: bool,
    pub initial_backoff_ms: u64,
    pub max_backoff_ms: u64,
    pub persist_debounce_ms: u64,
}

impl SyncTransportConfig {
    #[must_use]
    pub fn normalized(mut self) -> Self {
        let init = if self.initial_backoff_ms == 0 {
            DEFAULT_INITIAL_BACKOFF_MS
        } else {
            self.initial_backoff_ms.max(MIN_BACKOFF_MS)
        };
        let max_b = if self.max_backoff_ms == 0 {
            DEFAULT_MAX_BACKOFF_MS
        } else {
            self.max_backoff_ms
        };
        let persist = if self.persist_debounce_ms == 0 {
            DEFAULT_PERSIST_DEBOUNCE_MS
        } else {
            self.persist_debounce_ms.max(MIN_BACKOFF_MS)
        };
        self.initial_backoff_ms = init;
        self.max_backoff_ms = max_b.max(init);
        self.persist_debounce_ms = persist;
        self
    }
}

/// Terminal reason after which the transport never reconnects or emits duplicate terminal callbacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncTerminalReason {
    Stopped,
    BoardDeleted,
    AuthExpired,
    AuthRevoked,
}

/// Explicit transport lifecycle phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum SyncTransportPhase {
    Idle,
    Hydrating,
    Connecting { socket_gen: u64 },
    Open { socket_gen: u64 },
    Live { socket_gen: u64 },
    ProbingGuestAuth,
    Backoff { delay_ms: u64 },
    Terminal { reason: SyncTerminalReason },
}

/// User-visible connection indicator derived from FSM phase + pending outbox count.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncUiStatus {
    Offline,
    Syncing,
    Online,
}

/// Auth failure reason emitted to guest/owner shells.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncAuthErrorReason {
    Expired,
    Revoked,
}

/// Outcome of the pre-WebSocket cache + HTTP hydration pipeline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncHydrationOutcome {
    Ready,
    Deleted,
}

/// Events fed from host shells into [`super::SyncTransportFsm::step`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SyncTransportEvent {
    Start,
    HydrationFinished {
        outcome: SyncHydrationOutcome,
        #[serde(default)]
        current_seq: u64,
        #[serde(default)]
        persisted_seq: Option<u64>,
    },
    WsConstructFailed {
        socket_gen: u64,
    },
    WsOpened {
        socket_gen: u64,
    },
    WsSyncFrameApplied {
        socket_gen: u64,
        changed: bool,
        #[serde(default)]
        current_seq: u64,
        #[serde(default)]
        pending_count: usize,
    },
    WsSendFailed {
        socket_gen: u64,
        #[serde(default)]
        pending_count: usize,
    },
    WsClosed {
        socket_gen: u64,
        #[serde(default)]
        close_code: Option<u32>,
        #[serde(default)]
        http_status: Option<u32>,
        #[serde(default)]
        pending_count: usize,
    },
    GuestAuthProbeResult {
        #[serde(default)]
        http_status: Option<u32>,
    },
    ReconnectTimerFired,
    PersistTimerFired {
        #[serde(default)]
        current_seq: u64,
    },
    PersistCompleted {
        seq: u64,
    },
    OutboxFlushed {
        #[serde(default)]
        pending_count: usize,
    },
    Stop {
        #[serde(default)]
        current_seq: u64,
    },
}

/// Side-effect commands returned by [`super::SyncTransportFsm::step`] for host execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SyncTransportEffect {
    StartHydration,
    OpenSocket {
        socket_gen: u64,
    },
    CloseSocket {
        socket_gen: u64,
    },
    BridgeSyncConnected,
    BridgeSyncDisconnected,
    FlushOutbox,
    NotifyStatus {
        status: SyncUiStatus,
        pending: usize,
    },
    NotifyRemoteUpdate,
    ScheduleReconnect {
        delay_ms: u64,
    },
    CancelReconnectTimer,
    SchedulePersist {
        delay_ms: u64,
    },
    CancelPersistTimer,
    PersistSnapshotNow,
    RemoveCachedSnapshot,
    ProbeGuestAuth,
    NotifyBoardDeleted,
    NotifyAuthError {
        reason: SyncAuthErrorReason,
        close_code: u32,
    },
}
