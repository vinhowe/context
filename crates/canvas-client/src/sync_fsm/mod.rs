//! Sans-IO sync transport state machine shared by Web (`sync.ts`) and iPad (`CanvasSyncClient.swift`).
//!
//! Owns explicit transport lifecycle phases, stale-socket generation fencing,
//! exponential reconnect backoff, terminal auth/delete handling, guest auth probing,
//! and snapshot persistence debouncing. Host shells execute emitted [`SyncTransportEffect`]s.

mod types;

pub use types::{
    SyncAuthErrorReason, SyncHydrationOutcome, SyncTerminalReason, SyncTransportConfig,
    SyncTransportEffect, SyncTransportEvent, SyncTransportPhase, SyncUiStatus,
};

use serde::{Deserialize, Serialize};

use crate::sync_protocol::{
    SYNC_CLOSE_EXPIRED, SYNC_CLOSE_REVOKED, SYNC_DISPOSITION_DELETED, SYNC_DISPOSITION_EXPIRED,
    SYNC_DISPOSITION_REVOKED, classify_sync_close_code, classify_sync_http_status,
};

/// Explicit Sans-IO state machine for Web and iPad board sync transport.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncTransportFsm {
    pub config: SyncTransportConfig,
    pub phase: SyncTransportPhase,
    pub next_socket_gen: u64,
    pub backoff_ms: u64,
    pub last_persisted_seq: u64,
    pub persist_scheduled: bool,
}

/// JSON envelope returned by [`sync_fsm_step_json`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncTransportStepOutput {
    pub state: SyncTransportFsm,
    pub effects: Vec<SyncTransportEffect>,
}

impl SyncTransportFsm {
    /// Construct a new FSM in [`SyncTransportPhase::Idle`].
    #[must_use]
    pub fn new(config: SyncTransportConfig) -> Self {
        let config = config.normalized();
        let backoff_ms = config.initial_backoff_ms;
        Self {
            config,
            phase: SyncTransportPhase::Idle,
            next_socket_gen: 0,
            backoff_ms,
            last_persisted_seq: 0,
            persist_scheduled: false,
        }
    }

    /// Active socket generation when a socket attempt or connection is live.
    #[must_use]
    pub const fn active_socket_gen(&self) -> Option<u64> {
        match self.phase {
            SyncTransportPhase::Connecting { socket_gen }
            | SyncTransportPhase::Open { socket_gen }
            | SyncTransportPhase::Live { socket_gen } => Some(socket_gen),
            SyncTransportPhase::Idle
            | SyncTransportPhase::Hydrating
            | SyncTransportPhase::ProbingGuestAuth
            | SyncTransportPhase::Backoff { .. }
            | SyncTransportPhase::Terminal { .. } => None,
        }
    }

    /// Advance the FSM by one event and return ordered side effects for the host shell.
    #[must_use]
    pub fn step(&mut self, event: SyncTransportEvent) -> Vec<SyncTransportEffect> {
        let mut effects = Vec::new();
        match event {
            SyncTransportEvent::Start => self.on_start(&mut effects),
            SyncTransportEvent::HydrationFinished {
                outcome,
                current_seq,
                persisted_seq,
            } => self.on_hydration_finished(outcome, current_seq, persisted_seq, &mut effects),
            SyncTransportEvent::WsConstructFailed { socket_gen } => {
                self.on_ws_construct_failed(socket_gen, &mut effects);
            }
            SyncTransportEvent::WsOpened { socket_gen } => {
                self.on_ws_opened(socket_gen, &mut effects);
            }
            SyncTransportEvent::WsSyncFrameApplied {
                socket_gen,
                changed,
                current_seq,
                pending_count,
            } => self.on_sync_frame_applied(
                socket_gen,
                (changed, current_seq, pending_count),
                &mut effects,
            ),
            SyncTransportEvent::WsSendFailed {
                socket_gen,
                pending_count,
            } => self.on_ws_send_failed(socket_gen, pending_count, &mut effects),
            SyncTransportEvent::WsClosed {
                socket_gen,
                close_code,
                http_status,
                pending_count,
            } => self.on_ws_closed(
                socket_gen,
                (close_code, http_status),
                pending_count,
                &mut effects,
            ),
            SyncTransportEvent::GuestAuthProbeResult { http_status } => {
                self.on_guest_auth_probe(http_status, &mut effects);
            }
            SyncTransportEvent::ReconnectTimerFired => self.on_reconnect_timer(&mut effects),
            SyncTransportEvent::PersistTimerFired { current_seq } => {
                self.on_persist_timer(current_seq, &mut effects);
            }
            SyncTransportEvent::PersistCompleted { seq } => {
                self.last_persisted_seq = self.last_persisted_seq.max(seq);
            }
            SyncTransportEvent::OutboxFlushed { pending_count } => {
                self.on_outbox_flushed(pending_count, &mut effects);
            }
            SyncTransportEvent::Stop { current_seq } => self.on_stop(current_seq, &mut effects),
        }
        effects
    }

    const fn ui_status(&self, pending_count: usize) -> SyncUiStatus {
        if matches!(self.phase, SyncTransportPhase::Live { .. }) {
            if pending_count > 0 {
                SyncUiStatus::Syncing
            } else {
                SyncUiStatus::Online
            }
        } else {
            SyncUiStatus::Offline
        }
    }

    fn on_start(&mut self, effects: &mut Vec<SyncTransportEffect>) {
        if self.phase != SyncTransportPhase::Idle {
            return;
        }
        if self.config.can_hydrate {
            self.phase = SyncTransportPhase::Hydrating;
            effects.push(SyncTransportEffect::StartHydration);
        } else {
            self.transition_to_connecting(effects);
        }
    }

    fn on_hydration_finished(
        &mut self,
        outcome: SyncHydrationOutcome,
        current_seq: u64,
        persisted_seq: Option<u64>,
        effects: &mut Vec<SyncTransportEffect>,
    ) {
        if self.phase != SyncTransportPhase::Hydrating {
            return;
        }
        if outcome == SyncHydrationOutcome::Deleted {
            self.enter_terminal(SyncTerminalReason::BoardDeleted, effects);
            return;
        }
        if let Some(seq) = persisted_seq {
            self.last_persisted_seq = self.last_persisted_seq.max(seq);
        }
        self.maybe_schedule_persist(current_seq, effects);
        self.transition_to_connecting(effects);
    }

    fn on_ws_construct_failed(&mut self, socket_gen: u64, effects: &mut Vec<SyncTransportEffect>) {
        if self.phase == (SyncTransportPhase::Connecting { socket_gen }) {
            self.enter_backoff(effects);
        }
    }

    fn on_ws_opened(&mut self, socket_gen: u64, effects: &mut Vec<SyncTransportEffect>) {
        if self.phase != (SyncTransportPhase::Connecting { socket_gen }) {
            return;
        }
        self.phase = SyncTransportPhase::Open { socket_gen };
        effects.push(SyncTransportEffect::BridgeSyncConnected);
        effects.push(SyncTransportEffect::FlushOutbox);
    }

    fn on_sync_frame_applied(
        &mut self,
        socket_gen: u64,
        (changed, current_seq, pending_count): (bool, u64, usize),
        effects: &mut Vec<SyncTransportEffect>,
    ) {
        if self.active_socket_gen() != Some(socket_gen) {
            return;
        }
        self.phase = SyncTransportPhase::Live { socket_gen };
        self.backoff_ms = self.config.initial_backoff_ms;
        effects.push(SyncTransportEffect::FlushOutbox);
        effects.push(SyncTransportEffect::NotifyStatus {
            status: self.ui_status(pending_count),
            pending: pending_count,
        });
        if changed {
            effects.push(SyncTransportEffect::NotifyRemoteUpdate);
            self.maybe_schedule_persist(current_seq, effects);
        }
    }

    fn on_ws_send_failed(
        &mut self,
        socket_gen: u64,
        pending_count: usize,
        effects: &mut Vec<SyncTransportEffect>,
    ) {
        if self.active_socket_gen() != Some(socket_gen) {
            return;
        }
        effects.push(SyncTransportEffect::CloseSocket { socket_gen });
        effects.push(SyncTransportEffect::NotifyStatus {
            status: SyncUiStatus::Offline,
            pending: pending_count,
        });
    }

    fn on_ws_closed(
        &mut self,
        socket_gen: u64,
        (close_code, http_status): (Option<u32>, Option<u32>),
        pending_count: usize,
        effects: &mut Vec<SyncTransportEffect>,
    ) {
        if self.active_socket_gen() != Some(socket_gen) {
            return;
        }
        effects.push(SyncTransportEffect::CloseSocket { socket_gen });
        effects.push(SyncTransportEffect::BridgeSyncDisconnected);
        effects.push(SyncTransportEffect::NotifyStatus {
            status: SyncUiStatus::Offline,
            pending: pending_count,
        });
        effects.push(SyncTransportEffect::NotifyRemoteUpdate);

        if let Some(terminal) = classify_terminal_close(close_code, http_status) {
            self.enter_terminal(terminal, effects);
            return;
        }
        if self.config.is_guest && close_code == Some(1006) {
            self.phase = SyncTransportPhase::ProbingGuestAuth;
            effects.push(SyncTransportEffect::ProbeGuestAuth);
            return;
        }
        self.enter_backoff(effects);
    }

    fn on_guest_auth_probe(
        &mut self,
        http_status: Option<u32>,
        effects: &mut Vec<SyncTransportEffect>,
    ) {
        if self.phase != SyncTransportPhase::ProbingGuestAuth {
            return;
        }
        if let Some(status) = http_status {
            match classify_sync_http_status(status) {
                SYNC_DISPOSITION_EXPIRED => {
                    self.enter_terminal(SyncTerminalReason::AuthExpired, effects);
                    return;
                }
                SYNC_DISPOSITION_REVOKED => {
                    self.enter_terminal(SyncTerminalReason::AuthRevoked, effects);
                    return;
                }
                _ => {}
            }
        }
        self.enter_backoff(effects);
    }

    fn on_reconnect_timer(&mut self, effects: &mut Vec<SyncTransportEffect>) {
        if matches!(self.phase, SyncTransportPhase::Backoff { .. }) {
            self.transition_to_connecting(effects);
        }
    }

    fn on_persist_timer(&mut self, current_seq: u64, effects: &mut Vec<SyncTransportEffect>) {
        self.persist_scheduled = false;
        if !matches!(self.phase, SyncTransportPhase::Terminal { .. })
            && current_seq > 0
            && current_seq > self.last_persisted_seq
        {
            effects.push(SyncTransportEffect::PersistSnapshotNow);
        }
    }

    fn on_outbox_flushed(&self, pending_count: usize, effects: &mut Vec<SyncTransportEffect>) {
        if !matches!(self.phase, SyncTransportPhase::Terminal { .. }) {
            effects.push(SyncTransportEffect::NotifyStatus {
                status: self.ui_status(pending_count),
                pending: pending_count,
            });
        }
    }

    fn on_stop(&mut self, current_seq: u64, effects: &mut Vec<SyncTransportEffect>) {
        if matches!(self.phase, SyncTransportPhase::Terminal { .. }) {
            return;
        }
        if current_seq > 0 && current_seq > self.last_persisted_seq {
            effects.push(SyncTransportEffect::PersistSnapshotNow);
        }
        if let Some(socket_gen) = self.active_socket_gen() {
            effects.push(SyncTransportEffect::CloseSocket { socket_gen });
        }
        self.persist_scheduled = false;
        self.phase = SyncTransportPhase::Terminal {
            reason: SyncTerminalReason::Stopped,
        };
        effects.push(SyncTransportEffect::CancelReconnectTimer);
        effects.push(SyncTransportEffect::CancelPersistTimer);
    }

    fn maybe_schedule_persist(&mut self, current_seq: u64, effects: &mut Vec<SyncTransportEffect>) {
        if current_seq > 0 && current_seq > self.last_persisted_seq && !self.persist_scheduled {
            self.persist_scheduled = true;
            effects.push(SyncTransportEffect::SchedulePersist {
                delay_ms: self.config.persist_debounce_ms,
            });
        }
    }

    fn transition_to_connecting(&mut self, effects: &mut Vec<SyncTransportEffect>) {
        self.next_socket_gen = self.next_socket_gen.saturating_add(1);
        let socket_gen = self.next_socket_gen;
        self.phase = SyncTransportPhase::Connecting { socket_gen };
        effects.push(SyncTransportEffect::NotifyStatus {
            status: SyncUiStatus::Offline,
            pending: 0,
        });
        effects.push(SyncTransportEffect::OpenSocket { socket_gen });
    }

    fn enter_backoff(&mut self, effects: &mut Vec<SyncTransportEffect>) {
        let delay_ms = self.backoff_ms;
        self.backoff_ms = self
            .backoff_ms
            .saturating_mul(2)
            .min(self.config.max_backoff_ms);
        self.phase = SyncTransportPhase::Backoff { delay_ms };
        effects.push(SyncTransportEffect::ScheduleReconnect { delay_ms });
    }

    fn enter_terminal(
        &mut self,
        reason: SyncTerminalReason,
        effects: &mut Vec<SyncTransportEffect>,
    ) {
        self.persist_scheduled = false;
        self.phase = SyncTransportPhase::Terminal { reason };
        effects.push(SyncTransportEffect::CancelReconnectTimer);
        effects.push(SyncTransportEffect::CancelPersistTimer);
        match reason {
            SyncTerminalReason::Stopped => {}
            SyncTerminalReason::BoardDeleted => {
                effects.push(SyncTransportEffect::RemoveCachedSnapshot);
                effects.push(SyncTransportEffect::NotifyBoardDeleted);
            }
            SyncTerminalReason::AuthExpired => {
                effects.push(SyncTransportEffect::RemoveCachedSnapshot);
                effects.push(SyncTransportEffect::NotifyAuthError {
                    reason: SyncAuthErrorReason::Expired,
                    close_code: SYNC_CLOSE_EXPIRED,
                });
            }
            SyncTerminalReason::AuthRevoked => {
                effects.push(SyncTransportEffect::RemoveCachedSnapshot);
                effects.push(SyncTransportEffect::NotifyAuthError {
                    reason: SyncAuthErrorReason::Revoked,
                    close_code: SYNC_CLOSE_REVOKED,
                });
            }
        }
    }
}

const fn classify_terminal_close(
    close_code: Option<u32>,
    http_status: Option<u32>,
) -> Option<SyncTerminalReason> {
    if let Some(code) = close_code {
        match classify_sync_close_code(code) {
            SYNC_DISPOSITION_DELETED => return Some(SyncTerminalReason::BoardDeleted),
            SYNC_DISPOSITION_EXPIRED => return Some(SyncTerminalReason::AuthExpired),
            SYNC_DISPOSITION_REVOKED => return Some(SyncTerminalReason::AuthRevoked),
            _ => {}
        }
    }
    if let Some(status) = http_status {
        if status == 404 {
            return Some(SyncTerminalReason::BoardDeleted);
        }
        match classify_sync_http_status(status) {
            SYNC_DISPOSITION_EXPIRED => return Some(SyncTerminalReason::AuthExpired),
            SYNC_DISPOSITION_REVOKED => return Some(SyncTerminalReason::AuthRevoked),
            _ => {}
        }
    }
    None
}

/// JSON FFI/WASM entrypoint: initialize a [`SyncTransportFsm`] from [`SyncTransportConfig`] JSON.
#[must_use]
pub fn sync_fsm_init_json(config_json: &str) -> String {
    let config = serde_json::from_str::<SyncTransportConfig>(config_json).unwrap_or_default();
    serde_json::to_string(&SyncTransportFsm::new(config)).unwrap_or_else(|_| "{}".to_owned())
}

/// JSON FFI/WASM entrypoint: step a serialized [`SyncTransportFsm`] with a [`SyncTransportEvent`] JSON.
#[must_use]
pub fn sync_fsm_step_json(state_json: &str, event_json: &str) -> String {
    let Ok(mut state) = serde_json::from_str::<SyncTransportFsm>(state_json) else {
        return "{\"state\":null,\"effects\":[]}".to_owned();
    };
    let Ok(event) = serde_json::from_str::<SyncTransportEvent>(event_json) else {
        return serde_json::to_string(&SyncTransportStepOutput {
            state,
            effects: Vec::new(),
        })
        .unwrap_or_else(|_| "{\"state\":null,\"effects\":[]}".to_owned());
    };
    let effects = state.step(event);
    serde_json::to_string(&SyncTransportStepOutput { state, effects })
        .unwrap_or_else(|_| "{\"state\":null,\"effects\":[]}".to_owned())
}
