#![allow(
    dead_code,
    unused_macros,
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "shared canvas-client integration test helpers"
)]

use canvas_client::CanvasClientCore;
use serde_json::Value;

pub fn call_rpc(core: &mut CanvasClientCore, req: &Value) -> Value {
    let raw = core.call_json(&req.to_string());
    let parsed = serde_json::from_str(&raw);
    assert!(parsed.is_ok(), "invalid JSON response: {raw}");
    parsed.unwrap_or(Value::Null)
}

#[macro_export]
macro_rules! rpc {
    ($core:expr, $op:expr $(, $k:ident : $v:expr )* $(,)?) => {
        $crate::common::call_rpc(
            &mut $core,
            &serde_json::json!({ "op": $op $(, stringify!($k): $v )* }),
        )
    };
}
