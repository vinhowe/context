//! Shared RPC payload helpers, JSON serialization utilities, and declarative `define_rpc!` macro
//! backing `CanvasClientCore::call_json` and `static_call_json`.

use canvas_engine::InkOcrResult;
use canvas_math::{Oklch, Vec2};
use canvas_schema::{ClientKind, NodeId};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum EnumOrFallback<T> {
    Known(T),
    Other(String),
}

impl<T: Default> EnumOrFallback<T> {
    pub(crate) fn into_or_default(self) -> T {
        match self {
            Self::Known(v) => v,
            Self::Other(_) => T::default(),
        }
    }
}

impl EnumOrFallback<ClientKind> {
    pub(crate) fn resolve(self) -> ClientKind {
        match self {
            Self::Known(k) => k,
            Self::Other(s) => ClientKind::parse(&s),
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum ModeOrCode<T> {
    Known(T),
    Code(u8),
    Other(String),
}

impl<T> ModeOrCode<T> {
    pub(crate) fn resolve(self, from_u8: fn(u8) -> T, fallback: fn(&str) -> T) -> T {
        match self {
            Self::Known(v) => v,
            Self::Code(u) => from_u8(u),
            Self::Other(s) => fallback(&s),
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct OklchArgs {
    pub(crate) l: Option<f32>,
    pub(crate) c: Option<f32>,
    pub(crate) h: Option<f32>,
}

impl OklchArgs {
    pub(crate) fn sanitize(self, a: f32) -> Option<Oklch> {
        crate::sanitize_oklch(
            self.l.unwrap_or(f32::NAN),
            self.c.unwrap_or(f32::NAN),
            self.h.unwrap_or(f32::NAN),
            a,
        )
    }
}

#[derive(Deserialize)]
pub(crate) struct ViewportArgs {
    pub(crate) viewport_w: Option<f64>,
    pub(crate) viewport_h: Option<f64>,
}

impl ViewportArgs {
    pub(crate) fn vec2(self) -> Vec2 {
        Vec2::new(
            self.viewport_w.unwrap_or(f64::NAN),
            self.viewport_h.unwrap_or(f64::NAN),
        )
    }
}

#[derive(Deserialize)]
pub(crate) struct ScreenPosArgs {
    pub(crate) screen_x: Option<f64>,
    pub(crate) screen_y: Option<f64>,
}

impl ScreenPosArgs {
    pub(crate) fn vec2(self) -> Vec2 {
        Vec2::new(
            self.screen_x.unwrap_or(f64::NAN),
            self.screen_y.unwrap_or(f64::NAN),
        )
    }
}

#[derive(Deserialize)]
pub(crate) struct OcrItemPayload {
    node_id: String,
    ocr_text: String,
    #[serde(default)]
    confidence: Option<f32>,
    #[serde(default)]
    lang: Option<String>,
    #[serde(default)]
    updated_at_ms: Option<i64>,
}

impl OcrItemPayload {
    pub(crate) fn into_entry(self) -> Option<(NodeId, InkOcrResult)> {
        if self.node_id.is_empty() {
            return None;
        }
        Some((
            NodeId(self.node_id),
            InkOcrResult {
                ocr_text: self.ocr_text,
                confidence: self.confidence.unwrap_or(1.0),
                lang: self.lang,
                updated_at_ms: self.updated_at_ms.unwrap_or(0),
            },
        ))
    }
}

pub(crate) fn to_json<T: Serialize + ?Sized>(val: &T) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| "null".to_owned())
}

pub(crate) fn to_json_or<T: Serialize + ?Sized>(val: &T, fallback: &str) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| fallback.to_owned())
}

pub(crate) fn null_json() -> String {
    "null".to_owned()
}

/// Declare a tagged `#[serde(tag = "op", rename_all = "snake_case")]` RPC enum alongside a single
/// exhaustive dispatch function so each op's wire schema and handler live in one place.
macro_rules! define_rpc {
    (
        enum $enum_name:ident;
        fn $dispatch_fn:ident($($param:ident : $param_ty:ty),* $(,)?) {
            $(
                $variant:ident
                $( ( $arg:ident : $arg_ty:ty ) )?
                $( { $( $(#[$attr:meta])* $field:ident : $field_ty:ty ),* $(,)? } )?
                => $body:expr
            ),* $(,)?
        }
    ) => {
        #[derive(serde::Deserialize)]
        #[serde(tag = "op", rename_all = "snake_case")]
        enum $enum_name {
            $(
                $variant
                $( ($arg_ty) )?
                $( { $( $(#[$attr])* $field: $field_ty ),* } )?,
            )*
        }

        fn $dispatch_fn($($param: $param_ty,)* req: $enum_name) -> String {
            match req {
                $(
                    $enum_name::$variant
                    $( ($arg) )?
                    $( { $($field),* } )?
                    => $body,
                )*
            }
        }
    };
}

pub(crate) use define_rpc;
