use super::*;
use crate::tailscale::TailscalePeer;
use canvas_schema::deterministic_peer_hue;

#[test]
fn resolve_display_name_and_client_kind_precedence() {
    let tailnet_owner = SocketPolicy::owner_with_peer(Some(TailscalePeer {
        device_name: "muon".to_owned(),
        stable_id: "nMuOn".to_owned(),
        login_name: Some("user@github".to_owned()),
    }));
    // Owner tailnet device overrides generic "iPad" / "Web" with canonical Tailscale name.
    assert_eq!(
        resolve_display_name(&tailnet_owner, "iPad".to_owned(), false),
        "muon"
    );
    assert_eq!(
        resolve_client_kind(&tailnet_owner, ClientKind::Ipad, false),
        ClientKind::Ipad
    );
    assert_eq!(
        resolve_client_kind(&tailnet_owner, ClientKind::Desktop, false),
        ClientKind::Desktop
    );
    // AI agents keep their explicit display name and ClientKind::Agent.
    assert_eq!(
        resolve_display_name(&tailnet_owner, "Claude".to_owned(), true),
        "Claude"
    );
    assert_eq!(
        resolve_client_kind(&tailnet_owner, ClientKind::Web, true),
        ClientKind::Agent
    );

    // Fallback to incoming display_name when Tailscale WhoIs did not resolve.
    let unresolved_owner = SocketPolicy::owner_with_peer(None);
    assert_eq!(
        resolve_display_name(&unresolved_owner, "Web".to_owned(), false),
        "Web"
    );

    // Guest policy always resolves to Guest kind and Cloudflare nickname (or "Guest").
    let guest_named = SocketPolicy {
        is_guest: true,
        can_write: false,
        expires_at_unix: Some(2_000_000_000),
        share_jti: Some("jti".to_owned()),
        nickname: Some("Ada".to_owned()),
        device_name: Some("muon".to_owned()),
        device_id: None,
    };
    assert_eq!(
        resolve_display_name(&guest_named, "Spoof".to_owned(), false),
        "Ada"
    );
    assert_eq!(
        resolve_client_kind(&guest_named, ClientKind::Ipad, true),
        ClientKind::Guest
    );

    let guest_unnamed = SocketPolicy {
        nickname: None,
        ..guest_named
    };
    assert_eq!(
        resolve_display_name(&guest_unnamed, "Web".to_owned(), false),
        "Guest"
    );
}

#[test]
fn legacy_hello_without_client_kind_defaults_safely_and_sessions_keep_distinct_hues() {
    let raw_web = r#"{"type":"hello","board_id":"home","client_id":"web-aaa","last_seen_seq":0,"display_name":"Web","is_agent":false}"#;
    let parsed: SyncClientMsg = serde_json::from_str(raw_web).unwrap();
    let SyncClientMsg::Hello {
        client_kind,
        is_agent,
        ..
    } = parsed
    else {
        panic!("expected hello");
    };
    assert_eq!(client_kind, ClientKind::Web);
    assert!(!is_agent);

    let raw_agent = r#"{"type":"hello","board_id":"home","client_id":"mcp-1","last_seen_seq":0,"display_name":"Agent","is_agent":true}"#;
    let parsed_agent: SyncClientMsg = serde_json::from_str(raw_agent).unwrap();
    let SyncClientMsg::Hello {
        client_kind: kind_a,
        is_agent: agent_a,
        ..
    } = parsed_agent
    else {
        panic!("expected hello");
    };
    let policy = SocketPolicy::owner_with_peer(Some(TailscalePeer {
        device_name: "neutron".to_owned(),
        stable_id: String::new(),
        login_name: None,
    }));
    assert_eq!(
        resolve_client_kind(&policy, kind_a, agent_a),
        ClientKind::Agent
    );

    let hue1 = deterministic_peer_hue(&ClientId("web-session-1".to_owned()));
    let hue2 = deterministic_peer_hue(&ClientId("web-session-2".to_owned()));
    assert!((hue1 - hue2).abs() > 1.0);
}
