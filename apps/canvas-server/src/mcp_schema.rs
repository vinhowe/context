//! MCP `tools/list` schema catalog and standard MCP tool annotations.

use serde_json::{Value, json};

fn tool_annotations(read_only: bool, destructive: bool, idempotent: bool) -> Value {
    json!({
        "readOnlyHint": read_only,
        "destructiveHint": destructive,
        "idempotentHint": idempotent,
        "openWorldHint": false
    })
}

/// Complete list of MCP tools exposed by `canvas-server` (`POST /mcp`).
#[must_use]
pub(crate) fn tool_definitions() -> Value {
    let mut defs = core_tool_definitions();
    defs.extend(widget_tool_definitions());
    defs.extend(ocr_render_tool_definitions());
    defs.extend(collab_tool_definitions());
    Value::Array(defs)
}

fn core_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "canvas_list_boards",
            "description": "List available infinite canvas boards with their server sequence and node counts.",
            "annotations": tool_annotations(true, false, true),
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "canvas_create_board",
            "description": "Create a new infinite canvas board with an optional ID, title, parent folder, and tags.",
            "annotations": tool_annotations(false, false, false),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "title": { "type": "string" },
                    "parent_folder_id": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } }
                }
            }
        }),
        json!({
            "name": "canvas_get_semantic_tree",
            "description": "Read the canonical Semantic Tree of a canvas board in spatial reading order.",
            "annotations": tool_annotations(true, false, true),
            "inputSchema": {
                "type": "object",
                "properties": { "board_id": { "type": "string", "default": "home" } }
            }
        }),
        json!({
            "name": "canvas_dispatch_command",
            "description": "Apply a typed canvas Command through the authoritative sync engine and broadcast live to all connected Web and iPad peers.",
            "annotations": tool_annotations(false, true, false),
            "inputSchema": {
                "type": "object",
                "required": ["command"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "command": { "type": "object" }
                }
            }
        }),
        json!({
            "name": "canvas_edit_card_text",
            "description": "Collaboratively splice Markdown or LaTeX text inside a card via the board's Loro text CRDT, merging live with active human editors.",
            "annotations": tool_annotations(false, false, false),
            "inputSchema": {
                "type": "object",
                "required": ["node_id", "insert_text"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "utf16_start": { "type": "integer", "default": 0 },
                    "utf16_delete_len": { "type": "integer", "default": 0 },
                    "insert_text": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_undo_agent_turn",
            "description": "Atomically undo every mutation committed under a given agent_turn ID.",
            "annotations": tool_annotations(false, true, true),
            "inputSchema": {
                "type": "object",
                "required": ["agent_turn"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
    ]
}

fn widget_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "canvas_create_widget",
            "description": "Create a sandboxed AI HTML/JS widget node on the canvas board with explicit bounds and initial JSON state.",
            "annotations": tool_annotations(false, false, false),
            "inputSchema": {
                "type": "object",
                "required": ["bundle_id"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "bundle_id": { "type": "string" },
                    "title": { "type": "string" },
                    "html": { "type": "string" },
                    "state_json": { "type": ["string", "object"] },
                    "summary": { "type": "string" },
                    "bounds": { "type": "object" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_update_widget",
            "description": "Update an existing AI widget's title, HTML, JSON state, summary, cached snapshot data URL, or error message.",
            "annotations": tool_annotations(false, false, true),
            "inputSchema": {
                "type": "object",
                "required": ["node_id"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "title": { "type": "string" },
                    "html": { "type": "string" },
                    "state_json": { "type": ["string", "object"] },
                    "summary": { "type": "string" },
                    "snapshot_data_url": { "type": "string" },
                    "error_message": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_get_widget_snapshot",
            "description": "Read the board's canonical SemanticTree along with cached widget snapshot(s), state, and error status (pure Rust, no browser).",
            "annotations": tool_annotations(true, false, true),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" }
                }
            }
        }),
    ]
}

fn ocr_render_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "canvas_write_ink_ocr",
            "description": "Write recognized handwriting OCR text and metadata back onto one or more ink stroke nodes.",
            "annotations": tool_annotations(false, false, true),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "ocr_text": { "type": "string" },
                    "ocr_confidence": { "type": "number" },
                    "ocr_lang": { "type": "string" },
                    "ocr_updated_at_ms": { "type": "integer" },
                    "updates": { "type": "array" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_render_viewport",
            "description": "Render the board viewport headlessly in pure Rust (cards, Slug vector typography/math, ink, connectors, sections) and return a base64 PNG image + viewport metadata for visual AI inspection without Chromium.",
            "annotations": tool_annotations(true, false, true),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "width": { "type": "integer", "default": 1280, "minimum": 64, "maximum": 1920 },
                    "height": { "type": "integer", "default": 800, "minimum": 64, "maximum": 1440 },
                    "camera_x": { "type": "number" },
                    "camera_y": { "type": "number" },
                    "zoom": { "type": "number" },
                    "is_dark": { "type": "boolean", "default": false },
                    "show_grid": { "type": "boolean", "default": true }
                }
            }
        }),
    ]
}

fn collab_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "canvas_set_agent_presence",
            "description": "Show, move, or clear a live AI peer cursor and avatar on the board (auto-expires after TTL).",
            "annotations": tool_annotations(false, false, true),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "agent_id": { "type": "string", "default": "default" },
                    "display_name": { "type": "string", "default": "AI Agent" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "tool": { "type": "string", "default": "critique" },
                    "visible": { "type": "boolean", "default": true },
                    "ttl_secs": { "type": "integer", "minimum": 5, "maximum": 300 }
                }
            }
        }),
        json!({
            "name": "canvas_add_critique",
            "description": "Attach a spatial critique callout (card + bound arrow connector) to a target node or coordinate under one undoable agent_turn.",
            "annotations": tool_annotations(false, false, false),
            "inputSchema": {
                "type": "object",
                "required": ["body"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "body": { "type": "string" },
                    "severity": { "type": "string", "enum": ["info", "warn", "error"], "default": "info" },
                    "target_node_id": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "anchor_x": { "type": "number" },
                    "anchor_y": { "type": "number" },
                    "author": { "type": "string", "default": "AI Critique" },
                    "agent_id": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_resolve_critique",
            "description": "Resolve and remove a spatial critique card along with its anchor connector.",
            "annotations": tool_annotations(false, true, true),
            "inputSchema": {
                "type": "object",
                "required": ["node_id"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_upsert_live_frame",
            "description": "Create or update an Electron Live App Frame (bundle_id=app.frame) pointing at a local dev server (http://localhost|127.0.0.1) or https:// URL with optional phone/ipad/desktop preset.",
            "annotations": tool_annotations(false, false, true),
            "inputSchema": {
                "type": "object",
                "required": ["url"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "url": { "type": "string" },
                    "title": { "type": "string" },
                    "preset": { "type": "string", "enum": ["phone", "ipad", "desktop"] },
                    "bounds": { "type": "object" },
                    "agent_id": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
    ]
}
