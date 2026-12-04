//! Declarative `wasm-bindgen` expansion macros for `generated.rs`.

#[macro_export]
#[doc(hidden)]
macro_rules! wasm_bindings {
    ($( $kind:ident #[wasm_bindgen(js_name = $js:ident)] $fn_name:ident ( $($args:tt)* ) -> $ret:ident $( |$c:ident| )? { $($body:tt)* }; )*) => {
        $(
            $crate::wasm_collect_args!(
                @parse
                kind: $kind,
                js: $js,
                name: $fn_name,
                ret: $ret,
                core: [ $($c)? ],
                body: { $($body)* },
                params: [],
                rest: [ $($args)* ]
            );
        )*
    };
}

#[macro_export]
#[doc(hidden)]
macro_rules! wasm_collect_args {
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: []) => {
        $crate::wasm_emit_fn!(kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [, $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)*], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [str $v:ident $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)* $v: &str,], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [str_lossy $v:ident $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)* $v: &str,], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [opt_str $v:ident $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)* $v: Option<String>,], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [opt_u32 $v:ident $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)* $v: Option<u32>,], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [bytes $v:ident $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)* $v: &[u8],], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [f64_slice $v:ident $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)* $v: &[f64],], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], rest: [$ty:ident $v:ident $($rest:tt)*]) => {
        $crate::wasm_collect_args!(@parse kind: $kind, js: $js, name: $name, ret: $ret, core: [$($c)?], body: { $($body)* }, params: [$($p)* $v: $ty,], rest: [$($rest)*]);
    };
}

#[macro_export]
#[doc(hidden)]
macro_rules! wasm_emit_fn {
    // Top-level static functions
    (kind: static, js: $js:ident, name: $name:ident, ret: json, core: [], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen(js_name = $js)]
        #[must_use]
        pub fn $name($($p)*) -> String {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* })).unwrap_or_default()
        }
    };
    (kind: static, js: $js:ident, name: $name:ident, ret: opt_str, core: [], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen(js_name = $js)]
        #[must_use]
        pub fn $name($($p)*) -> Option<String> {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* })).unwrap_or(None)
        }
    };
    (kind: static, js: $js:ident, name: $name:ident, ret: bytes, core: [], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen(js_name = $js)]
        #[must_use]
        pub fn $name($($p)*) -> Vec<u8> {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* })).unwrap_or_default()
        }
    };
    (kind: static, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen(js_name = $js)]
        #[must_use]
        pub fn $name($($p)*) -> $ret {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* })).unwrap_or_default()
        }
    };
    // Mutable methods on WasmCanvas
    (kind: mut, js: $js:ident, name: $name:ident, ret: void, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            pub fn $name(&mut self, $($p)*) {
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &mut self.core;
                    $($body)*
                }));
            }
        }
    };
    (kind: mut, js: $js:ident, name: $name:ident, ret: str, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[must_use]
            pub fn $name(&mut self, $($p)*) -> String {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &mut self.core;
                    $($body)*
                }))
                .unwrap_or_default()
            }
        }
    };
    (kind: mut, js: $js:ident, name: $name:ident, ret: json, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[expect(clippy::missing_errors_doc, reason = "generated WASM boundary")]
            pub fn $name(&mut self, $($p)*) -> Result<String, JsValue> {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &mut self.core;
                    Ok($($body)*)
                }))
                .unwrap_or_else(|_| Err(JsValue::from_str("internal wasm panic contained")))
            }
        }
    };
    (kind: mut, js: $js:ident, name: $name:ident, ret: result_void, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[expect(clippy::missing_errors_doc, reason = "generated WASM boundary")]
            pub fn $name(&mut self, $($p)*) -> Result<(), JsValue> {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &mut self.core;
                    ($($body)*).map_err(|e| JsValue::from_str(&e))
                }))
                .unwrap_or_else(|_| Err(JsValue::from_str("internal wasm panic contained")))
            }
        }
    };
    (kind: mut, js: $js:ident, name: $name:ident, ret: result_bool, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[expect(clippy::missing_errors_doc, reason = "generated WASM boundary")]
            pub fn $name(&mut self, $($p)*) -> Result<bool, JsValue> {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &mut self.core;
                    ($($body)*).map_err(|e| JsValue::from_str(&e))
                }))
                .unwrap_or_else(|_| Err(JsValue::from_str("internal wasm panic contained")))
            }
        }
    };
    (kind: mut, js: $js:ident, name: $name:ident, ret: result_str, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[expect(clippy::missing_errors_doc, reason = "generated WASM boundary")]
            pub fn $name(&mut self, $($p)*) -> Result<String, JsValue> {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &mut self.core;
                    ($($body)*).map_err(|e| JsValue::from_str(&e))
                }))
                .unwrap_or_else(|_| Err(JsValue::from_str("internal wasm panic contained")))
            }
        }
    };
    (kind: mut, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            pub fn $name(&mut self, $($p)*) -> $ret {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &mut self.core;
                    $($body)*
                }))
                .unwrap_or_default()
            }
        }
    };
    // Immutable methods on WasmCanvas
    (kind: ref, js: $js:ident, name: $name:ident, ret: str, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[must_use]
            pub fn $name(&self, $($p)*) -> String {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &self.core;
                    $($body)*
                }))
                .unwrap_or_default()
            }
        }
    };
    (kind: ref, js: $js:ident, name: $name:ident, ret: opt_str, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[must_use]
            pub fn $name(&self, $($p)*) -> Option<String> {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &self.core;
                    $($body)*
                }))
                .unwrap_or(None)
            }
        }
    };
    (kind: ref, js: $js:ident, name: $name:ident, ret: json, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[expect(clippy::missing_errors_doc, reason = "generated WASM boundary")]
            pub fn $name(&self, $($p)*) -> Result<String, JsValue> {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &self.core;
                    Ok($($body)*)
                }))
                .unwrap_or_else(|_| Err(JsValue::from_str("internal wasm panic contained")))
            }
        }
    };
    (kind: ref, js: $js:ident, name: $name:ident, ret: result_bytes, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[expect(clippy::missing_errors_doc, reason = "generated WASM boundary")]
            pub fn $name(&self, $($p)*) -> Result<Vec<u8>, JsValue> {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &self.core;
                    ($($body)*).map_err(|e| JsValue::from_str(&e))
                }))
                .unwrap_or_else(|_| Err(JsValue::from_str("internal wasm panic contained")))
            }
        }
    };
    (kind: ref, js: $js:ident, name: $name:ident, ret: $ret:ident, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*]) => {
        #[wasm_bindgen]
        impl WasmCanvas {
            #[wasm_bindgen(js_name = $js)]
            #[must_use]
            pub fn $name(&self, $($p)*) -> $ret {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let $c = &self.core;
                    $($body)*
                }))
                .unwrap_or_default()
            }
        }
    };
}
