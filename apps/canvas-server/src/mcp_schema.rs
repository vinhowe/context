//! MCP `tools/list` schema catalog and standard MCP tool annotations.

use serde_json::{Map, Value, json};

macro_rules! props {
    () => { Value::Object(Map::new()) };
    (@val str) => { json!({ "type": "string" }) };
    (@val num) => { json!({ "type": "number" }) };
    (@val int) => { json!({ "type": "integer" }) };
    (@val obj) => { json!({ "type": "object" }) };
    (@val arr) => { json!({ "type": "array" }) };
    (@val $custom:tt) => { json!($custom) };
    ($( $k:literal : $v:tt ),+ $(,)?) => {{
        let mut m = Map::new();
        $( m.insert($k.to_owned(), props!(@val $v)); )+
        Value::Object(m)
    }};
}

fn tool_def(
    name: &str,
    description: &str,
    (read_only, destructive, idempotent): (bool, bool, bool),
    required: &[&str],
    properties: Value,
) -> Value {
    let mut schema = Map::new();
    schema.insert("type".to_owned(), json!("object"));
    if !required.is_empty() {
        schema.insert("required".to_owned(), json!(required));
    }
    schema.insert("properties".to_owned(), properties);
    json!({
        "name": name,
        "description": description,
        "annotations": {
            "readOnlyHint": read_only,
            "destructiveHint": destructive,
            "idempotentHint": idempotent,
            "openWorldHint": false
        },
        "inputSchema": Value::Object(schema)
    })
}

fn board_tool_def(
    name: &str,
    description: &str,
    hints: (bool, bool, bool),
    required: &[&str],
    has_agent_turn: bool,
    mut properties: Value,
) -> Value {
    if let Some(map) = properties.as_object_mut() {
        map.insert(
            "board_id".to_owned(),
            json!({ "type": "string", "default": "home" }),
        );
        if has_agent_turn {
            map.insert("agent_turn".to_owned(), json!({ "type": "string" }));
        }
    }
    tool_def(name, description, hints, required, properties)
}

/// Complete list of MCP tools exposed by `canvas-server` (`POST /mcp`).
#[must_use]
pub(crate) fn tool_definitions() -> Value {
    Value::Array(vec![
        tool_def(
            "canvas_list_boards",
            "List available infinite canvas boards with their server sequence and node counts.",
            (true, false, true),
            &[],
            props! {},
        ),
        tool_def(
            "canvas_create_board",
            "Create a new infinite canvas board with an optional ID, title, parent folder, and tags.",
            (false, false, false),
            &[],
            props! {
                "id": str, "title": str, "parent_folder_id": str,
                "tags": { "type": "array", "items": { "type": "string" } },
            },
        ),
        board_tool_def(
            "canvas_get_semantic_tree",
            "Read the canonical Semantic Tree of a canvas board in spatial reading order.",
            (true, false, true),
            &[],
            false,
            props! {},
        ),
        board_tool_def(
            "canvas_dispatch_command",
            "Apply a typed canvas Command through the authoritative sync engine and broadcast live to all connected Web and iPad peers.",
            (false, true, false),
            &["command"],
            false,
            props! { "command": obj },
        ),
        board_tool_def(
            "canvas_edit_card_text",
            "Collaboratively splice Markdown or LaTeX text inside a card via the board's Loro text CRDT, merging live with active human editors.",
            (false, false, false),
            &["node_id", "insert_text"],
            true,
            props! {
                "node_id": str, "insert_text": str,
                "utf16_start": { "type": "integer", "default": 0 },
                "utf16_delete_len": { "type": "integer", "default": 0 },
            },
        ),
        board_tool_def(
            "canvas_undo_agent_turn",
            "Atomically undo every mutation committed under a given agent_turn ID.",
            (false, true, true),
            &["agent_turn"],
            true,
            props! {},
        ),
        board_tool_def(
            "canvas_create_widget",
            "Create a sandboxed AI HTML/JS widget node on the canvas board with explicit bounds and initial JSON state.",
            (false, false, false),
            &["bundle_id"],
            true,
            props! {
                "node_id": str, "bundle_id": str, "title": str, "html": str, "summary": str,
                "state_json": { "type": ["string", "object"] }, "bounds": obj,
            },
        ),
        board_tool_def(
            "canvas_update_widget",
            "Update an existing AI widget's title, HTML, JSON state, summary, cached snapshot data URL, or error message.",
            (false, false, true),
            &["node_id"],
            true,
            props! {
                "node_id": str, "title": str, "html": str, "summary": str,
                "snapshot_data_url": str, "error_message": str,
                "state_json": { "type": ["string", "object"] },
            },
        ),
        board_tool_def(
            "canvas_get_widget_snapshot",
            "Read the board's canonical SemanticTree along with cached widget snapshot(s), state, and error status (pure Rust, no browser).",
            (true, false, true),
            &[],
            false,
            props! { "node_id": str },
        ),
        board_tool_def(
            "canvas_write_ink_ocr",
            "Write recognized handwriting OCR text and metadata back onto one or more ink stroke nodes.",
            (false, false, true),
            &[],
            true,
            props! {
                "node_id": str, "ocr_text": str, "ocr_confidence": num, "ocr_lang": str,
                "ocr_updated_at_ms": int, "updates": arr,
            },
        ),
        board_tool_def(
            "canvas_render_viewport",
            "Render the board viewport headlessly in pure Rust (cards, Slug vector typography/math, ink, connectors, sections) and return a base64 PNG image + viewport metadata for visual AI inspection without Chromium.",
            (true, false, true),
            &[],
            false,
            props! {
                "width": { "type": "integer", "default": 1280, "minimum": 64, "maximum": 1920 },
                "height": { "type": "integer", "default": 800, "minimum": 64, "maximum": 1440 },
                "camera_x": num, "camera_y": num, "zoom": num,
                "is_dark": { "type": "boolean", "default": false },
                "show_grid": { "type": "boolean", "default": true },
            },
        ),
        board_tool_def(
            "canvas_set_agent_presence",
            "Show, move, or clear a live AI peer cursor and avatar on the board (auto-expires after TTL).",
            (false, false, true),
            &[],
            false,
            props! {
                "agent_id": { "type": "string", "default": "default" },
                "display_name": { "type": "string", "default": "AI Agent" },
                "x": num, "y": num,
                "tool": { "type": "string", "default": "critique" },
                "visible": { "type": "boolean", "default": true },
                "ttl_secs": { "type": "integer", "minimum": 5, "maximum": 300 },
            },
        ),
        board_tool_def(
            "canvas_add_critique",
            "Attach a spatial critique callout (card + bound arrow connector) to a target node or coordinate under one undoable agent_turn.",
            (false, false, false),
            &["body"],
            true,
            props! {
                "body": str, "target_node_id": str, "agent_id": str,
                "severity": { "type": "string", "enum": ["info", "warn", "error"], "default": "info" },
                "x": num, "y": num, "anchor_x": num, "anchor_y": num,
                "author": { "type": "string", "default": "AI Critique" },
            },
        ),
        board_tool_def(
            "canvas_resolve_critique",
            "Resolve and remove a spatial critique card along with its anchor connector.",
            (false, true, true),
            &["node_id"],
            true,
            props! { "node_id": str },
        ),
        board_tool_def(
            "canvas_list_comments",
            "List FigJam-style spatial comment threads on a board with resolved coordinates, replies, and reactions.",
            (true, false, true),
            &[],
            false,
            props! {
                "status": { "type": "string", "enum": ["open", "resolved", "all"], "default": "all" },
            },
        ),
        board_tool_def(
            "canvas_add_comment",
            "Pin a new spatial comment thread to a target node or world coordinate.",
            (false, false, false),
            &["body"],
            true,
            props! {
                "body": str, "target_node_id": str, "x": num, "y": num, "u": num, "v": num,
                "author": { "type": "string", "default": "AI Agent" }, "agent_id": str,
            },
        ),
        board_tool_def(
            "canvas_reply_comment",
            "Append a reply to an existing spatial comment thread.",
            (false, false, false),
            &["node_id", "body"],
            true,
            props! {
                "node_id": str, "body": str,
                "author": { "type": "string", "default": "AI Agent" }, "agent_id": str,
            },
        ),
        board_tool_def(
            "canvas_resolve_comment",
            "Mark an existing spatial comment thread as resolved or reopened.",
            (false, false, true),
            &["node_id"],
            true,
            props! {
                "node_id": str,
                "resolved": { "type": "boolean", "default": true },
                "author": { "type": "string", "default": "AI Agent" },
            },
        ),
        board_tool_def(
            "canvas_upsert_live_frame",
            "Create or update an Electron Live App Frame (bundle_id=app.frame) pointing at a local dev server (http://localhost|127.0.0.1) or https:// URL with optional phone/ipad/desktop preset.",
            (false, false, true),
            &["url"],
            true,
            props! {
                "node_id": str, "url": str, "title": str, "bounds": obj, "agent_id": str,
                "preset": { "type": "string", "enum": ["phone", "ipad", "desktop"] },
            },
        ),
    ])
}
