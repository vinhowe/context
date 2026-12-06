use canvas_client::{
    SyncAuthErrorReason, SyncHydrationOutcome, SyncTerminalReason, SyncTransportConfig,
    SyncTransportEffect, SyncTransportEvent, SyncTransportFsm, SyncTransportPhase,
    SyncTransportStepOutput, SyncUiStatus, static_call_json,
};

fn step_drop_cycle(fsm: &mut SyncTransportFsm, socket_gen: u64) -> Option<u64> {
    let open_fx = fsm.step(SyncTransportEvent::WsOpened { socket_gen });
    assert!(open_fx.contains(&SyncTransportEffect::BridgeSyncConnected));
    assert!(!open_fx.iter().any(|fx| matches!(
        fx,
        SyncTransportEffect::NotifyStatus {
            status: SyncUiStatus::Online,
            ..
        }
    )));
    let close_fx = fsm.step(SyncTransportEvent::WsClosed {
        socket_gen,
        close_code: Some(1006),
        http_status: None,
        pending_count: 0,
    });
    let delay = close_fx.iter().find_map(|fx| match *fx {
        SyncTransportEffect::ScheduleReconnect { delay_ms } => Some(delay_ms),
        _ => None,
    });
    let retry_fx = fsm.step(SyncTransportEvent::ReconnectTimerFired);
    assert!(retry_fx.contains(&SyncTransportEffect::OpenSocket {
        socket_gen: socket_gen + 1
    }));
    delay
}

#[test]
fn open_then_immediate_drop_never_flashes_online_and_backs_off_until_live() {
    let mut fsm = SyncTransportFsm::new(SyncTransportConfig {
        is_guest: false,
        can_hydrate: false,
        initial_backoff_ms: 50,
        max_backoff_ms: 400,
        persist_debounce_ms: 2_000,
    });

    let start_fx = fsm.step(SyncTransportEvent::Start);
    assert!(matches!(
        fsm.phase,
        SyncTransportPhase::Connecting { socket_gen: 1 }
    ));
    assert!(start_fx.contains(&SyncTransportEffect::OpenSocket { socket_gen: 1 }));
    assert!(fsm.step(SyncTransportEvent::Start).is_empty());

    let delays: Vec<u64> = (1..=3)
        .filter_map(|g| step_drop_cycle(&mut fsm, g))
        .collect();
    assert_eq!(delays, vec![50, 100, 200]);

    // Stale socket close from gen 1 must be ignored while gen 4 is active.
    assert!(
        fsm.step(SyncTransportEvent::WsClosed {
            socket_gen: 1,
            close_code: Some(1006),
            http_status: None,
            pending_count: 0,
        })
        .is_empty()
    );

    // First valid sync frame promotes to Live and resets backoff to 50ms.
    let _ = fsm.step(SyncTransportEvent::WsOpened { socket_gen: 4 });
    let live_fx = fsm.step(SyncTransportEvent::WsSyncFrameApplied {
        socket_gen: 4,
        changed: true,
        current_seq: 12,
        pending_count: 0,
    });
    assert!(matches!(
        fsm.phase,
        SyncTransportPhase::Live { socket_gen: 4 }
    ));
    assert!(live_fx.contains(&SyncTransportEffect::NotifyStatus {
        status: SyncUiStatus::Online,
        pending: 0,
    }));
    assert!(live_fx.contains(&SyncTransportEffect::SchedulePersist { delay_ms: 2_000 }));

    let drop_after_live = fsm.step(SyncTransportEvent::WsClosed {
        socket_gen: 4,
        close_code: Some(1006),
        http_status: None,
        pending_count: 0,
    });
    assert!(drop_after_live.contains(&SyncTransportEffect::ScheduleReconnect { delay_ms: 50 }));
}

#[test]
fn terminal_close_and_guest_probe_invariants() {
    let mut deleted = SyncTransportFsm::new(SyncTransportConfig::default());
    let _ = deleted.step(SyncTransportEvent::Start);
    let fx = deleted.step(SyncTransportEvent::WsClosed {
        socket_gen: 1,
        close_code: Some(4004),
        http_status: None,
        pending_count: 0,
    });
    assert_eq!(
        deleted.phase,
        SyncTransportPhase::Terminal {
            reason: SyncTerminalReason::BoardDeleted
        }
    );
    assert!(fx.contains(&SyncTransportEffect::RemoveCachedSnapshot));
    assert!(fx.contains(&SyncTransportEffect::NotifyBoardDeleted));
    assert!(
        !fx.iter()
            .any(|e| matches!(e, SyncTransportEffect::ScheduleReconnect { .. }))
    );
    // Stop after BoardDeleted must NOT persist snapshot or re-emit notifications.
    assert!(
        deleted
            .step(SyncTransportEvent::Stop { current_seq: 99 })
            .is_empty()
    );

    // Guest 1006 probes auth; if stopped before probe resolves, late 403 is ignored.
    let mut guest = SyncTransportFsm::new(SyncTransportConfig {
        is_guest: true,
        ..SyncTransportConfig::default()
    });
    let _ = guest.step(SyncTransportEvent::Start);
    let probe_fx = guest.step(SyncTransportEvent::WsClosed {
        socket_gen: 1,
        close_code: Some(1006),
        http_status: None,
        pending_count: 0,
    });
    assert_eq!(guest.phase, SyncTransportPhase::ProbingGuestAuth);
    assert!(probe_fx.contains(&SyncTransportEffect::ProbeGuestAuth));
    let _ = guest.step(SyncTransportEvent::Stop { current_seq: 0 });
    assert!(
        guest
            .step(SyncTransportEvent::GuestAuthProbeResult {
                http_status: Some(403),
            })
            .is_empty()
    );

    // Guest 1006 probe returning 401 -> AuthExpired; 500 -> Backoff.
    let mut guest_exp = SyncTransportFsm::new(SyncTransportConfig {
        is_guest: true,
        ..SyncTransportConfig::default()
    });
    let _ = guest_exp.step(SyncTransportEvent::Start);
    let _ = guest_exp.step(SyncTransportEvent::WsClosed {
        socket_gen: 1,
        close_code: Some(1006),
        http_status: None,
        pending_count: 0,
    });
    let exp_fx = guest_exp.step(SyncTransportEvent::GuestAuthProbeResult {
        http_status: Some(401),
    });
    assert!(exp_fx.contains(&SyncTransportEffect::NotifyAuthError {
        reason: SyncAuthErrorReason::Expired,
        close_code: 4001,
    }));
}

#[test]
fn hydration_and_json_ffi_roundtrip() {
    let step_rpc = |state_json: &str, event_json: &str| -> SyncTransportStepOutput {
        let out = static_call_json(
            &serde_json::json!({"op":"sync_fsm_step","state_json":state_json,"event_json":event_json})
                .to_string(),
        );
        serde_json::from_str(&out).unwrap()
    };
    let state0 = static_call_json(
        &serde_json::json!({
            "op": "sync_fsm_init",
            "config_json": r#"{"can_hydrate":true,"initial_backoff_ms":500,"max_backoff_ms":8000}"#
        })
        .to_string(),
    );
    let out1 = step_rpc(&state0, r#"{"type":"start"}"#);
    assert_eq!(out1.state.phase, SyncTransportPhase::Hydrating);
    assert_eq!(out1.effects, vec![SyncTransportEffect::StartHydration]);

    let state1 = serde_json::to_string(&out1.state).unwrap();
    let out2 = step_rpc(
        &state1,
        &serde_json::to_string(&SyncTransportEvent::HydrationFinished {
            outcome: SyncHydrationOutcome::Ready,
            current_seq: 24,
            persisted_seq: Some(24),
        })
        .unwrap(),
    );
    assert_eq!(
        out2.state.phase,
        SyncTransportPhase::Connecting { socket_gen: 1 }
    );
    assert_eq!(out2.state.last_persisted_seq, 24);
    assert!(
        !out2
            .effects
            .iter()
            .any(|e| matches!(e, SyncTransportEffect::SchedulePersist { .. }))
    );

    // Stop when seq advanced past persisted_seq must emit PersistSnapshotNow.
    let state2 = serde_json::to_string(&out2.state).unwrap();
    let out3 = step_rpc(&state2, r#"{"type":"stop","current_seq":30}"#);
    assert!(
        out3.effects
            .contains(&SyncTransportEffect::PersistSnapshotNow)
    );
    assert!(
        out3.effects
            .contains(&SyncTransportEffect::CloseSocket { socket_gen: 1 })
    );
}
