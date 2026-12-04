//! Declarative C-ABI expansion macros for `c_abi/generated.rs`.

#[macro_export]
#[doc(hidden)]
macro_rules! ffi_bindings {
    ($( $kind:ident $name:ident ( $($args:tt)* ) -> $ret:ident $( ( $fb:literal ) )? => $( |$c:ident| )? { $($body:tt)* }; )*) => {
        $(
            $crate::ffi_collect_args!(
                @parse
                kind: $kind,
                name: $name,
                ret: $ret $( ( $fb ) )?,
                core: [ $($c)? ],
                body: { $($body)* },
                params: [],
                convs: [],
                rest: [ $($args)* ]
            );
        )*
    };
}

#[macro_export]
#[doc(hidden)]
macro_rules! ffi_ret_default {
    (void) => {
        ()
    };
    (bool) => {
        false
    };
    (u8) => {
        0
    };
    (u32) => {
        0
    };
    (u64) => {
        0
    };
    (usize) => {
        0
    };
    (f32) => {
        0.0
    };
    (f64) => {
        0.0
    };
    (opt_str) => {
        ptr::null_mut()
    };
    (json($fb:literal)) => {
        to_c_string($fb)
    };
    (bytes) => {
        ptr::null_mut()
    };
    (opt_bytes) => {
        ptr::null_mut()
    };
}

#[macro_export]
#[doc(hidden)]
macro_rules! ffi_collect_args {
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: []) => {
        $crate::ffi_emit_fn!(kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* }, params: [$($p)*], convs: [$($conv)*]);
    };
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: [, $($rest:tt)*]) => {
        $crate::ffi_collect_args!(@parse kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* }, params: [$($p)*], convs: [$($conv)*], rest: [$($rest)*]);
    };
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: [str $v:ident $($rest:tt)*]) => {
        $crate::ffi_collect_args!(
            @parse kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* },
            params: [$($p)* $v: *const c_char,],
            convs: [$($conv)* let Some($v) = (unsafe { str_from_c($v) }) else { return $crate::ffi_ret_default!($ret $( ( $fb ) )?); };],
            rest: [$($rest)*]
        );
    };
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: [str_lossy $v:ident $($rest:tt)*]) => {
        $crate::ffi_collect_args!(
            @parse kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* },
            params: [$($p)* $v: *const c_char,],
            convs: [$($conv)* let $v = unsafe { str_lossy_from_c($v) };],
            rest: [$($rest)*]
        );
    };
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: [opt_str $v:ident $($rest:tt)*]) => {
        $crate::ffi_collect_args!(
            @parse kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* },
            params: [$($p)* $v: *const c_char,],
            convs: [$($conv)* let $v = optional_cstr($v);],
            rest: [$($rest)*]
        );
    };
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: [bytes $v:ident $len:ident $($rest:tt)*]) => {
        $crate::ffi_collect_args!(
            @parse kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* },
            params: [$($p)* $v: *const u8, $len: usize,],
            convs: [$($conv)* if $v.is_null() || $len == 0 { return $crate::ffi_ret_default!($ret $( ( $fb ) )?); } let $v = unsafe { core::slice::from_raw_parts($v, $len) };],
            rest: [$($rest)*]
        );
    };
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: [f64_slice $v:ident $len:ident $($rest:tt)*]) => {
        $crate::ffi_collect_args!(
            @parse kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* },
            params: [$($p)* $v: *const f64, $len: usize,],
            convs: [$($conv)* if $v.is_null() || $len < 4 { return $crate::ffi_ret_default!($ret $( ( $fb ) )?); } let $v = unsafe { core::slice::from_raw_parts($v, $len) };],
            rest: [$($rest)*]
        );
    };
    (@parse kind: $kind:ident, name: $name:ident, ret: $ret:ident $( ( $fb:literal ) )?, core: [$($c:ident)?], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*], rest: [$ty:ident $v:ident $($rest:tt)*]) => {
        $crate::ffi_collect_args!(
            @parse kind: $kind, name: $name, ret: $ret $( ( $fb ) )?, core: [$($c)?], body: { $($body)* },
            params: [$($p)* $v: $ty,],
            convs: [$($conv)*],
            rest: [$($rest)*]
        );
    };
}

#[macro_export]
#[doc(hidden)]
macro_rules! ffi_emit_fn {
    // Safe static (no pointer args)
    (kind: static, name: $name:ident, ret: json($fb:literal), core: [], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name($($p)*) -> *mut c_char {
            $($conv)*
            let s: String = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* }))
                .unwrap_or_else(|_| $fb.to_owned());
            to_c_string(&s)
        }
    };
    (kind: static, name: $name:ident, ret: $ret:ident, core: [], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name($($p)*) -> $ret {
            $($conv)*
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* })).unwrap_or_default()
        }
    };
    // Unsafe static (pointer args / bytes return)
    (kind: unsafe_static, name: $name:ident, ret: json($fb:literal), core: [], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name($($p)*) -> *mut c_char {
            $($conv)*
            let s: String = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* }))
                .unwrap_or_else(|_| $fb.to_owned());
            to_c_string(&s)
        }
    };
    (kind: unsafe_static, name: $name:ident, ret: opt_str, core: [], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name($($p)*) -> *mut c_char {
            $($conv)*
            let opt: Option<String> = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* }))
                .unwrap_or(None);
            opt.map_or(ptr::null_mut(), |s| to_c_string(&s))
        }
    };
    (kind: unsafe_static, name: $name:ident, ret: bytes, core: [], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name($($p)* out_len: *mut usize) -> *mut u8 {
            if !out_len.is_null() { unsafe { *out_len = 0 }; }
            $($conv)*
            let res: Vec<u8> = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* })).unwrap_or_default();
            unsafe { to_c_bytes(res, out_len) }
        }
    };
    (kind: unsafe_static, name: $name:ident, ret: $ret:ident, core: [], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name($($p)*) -> $ret {
            $($conv)*
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| { $($body)* })).unwrap_or_default()
        }
    };
    // Safe handle methods (only scalar args)
    (kind: method, name: $name:ident, ret: json($fb:literal), core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) -> *mut c_char {
            $($conv)*
            let s = with_handle(handle, |$c| { $($body)* });
            if s.is_empty() { to_c_string($fb) } else { to_c_string(&s) }
        }
    };
    (kind: method, name: $name:ident, ret: opt_str, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) -> *mut c_char {
            $($conv)*
            let opt: Option<String> = with_handle(handle, |$c| { $($body)* });
            opt.map_or(ptr::null_mut(), |s| to_c_string(&s))
        }
    };
    (kind: method, name: $name:ident, ret: void, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) {
            $($conv)*
            with_handle(handle, |$c| { $($body)* });
        }
    };
    (kind: method, name: $name:ident, ret: $ret:ident, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) -> $ret {
            $($conv)*
            with_handle(handle, |$c| { $($body)* })
        }
    };
    // Unsafe handle methods (pointer args / bytes return)
    (kind: unsafe_method, name: $name:ident, ret: json($fb:literal), core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) -> *mut c_char {
            $($conv)*
            let s = with_handle(handle, |$c| { $($body)* });
            if s.is_empty() { to_c_string($fb) } else { to_c_string(&s) }
        }
    };
    (kind: unsafe_method, name: $name:ident, ret: opt_str, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) -> *mut c_char {
            $($conv)*
            let opt: Option<String> = with_handle(handle, |$c| { $($body)* });
            opt.map_or(ptr::null_mut(), |s| to_c_string(&s))
        }
    };
    (kind: unsafe_method, name: $name:ident, ret: opt_bytes, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name(handle: *mut CanvasHandle, $($p)* out_len: *mut usize) -> *mut u8 {
            if !out_len.is_null() { unsafe { *out_len = 0 }; }
            $($conv)*
            let opt: Option<Vec<u8>> = with_handle(handle, |$c| { $($body)* });
            opt.map_or(ptr::null_mut(), |bytes| unsafe { to_c_bytes(bytes, out_len) })
        }
    };
    (kind: unsafe_method, name: $name:ident, ret: void, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) {
            $($conv)*
            with_handle(handle, |$c| { $($body)* });
        }
    };
    (kind: unsafe_method, name: $name:ident, ret: $ret:ident, core: [$c:ident], body: { $($body:tt)* }, params: [$($p:tt)*], convs: [$($conv:tt)*]) => {
        #[unsafe(no_mangle)]
        #[expect(clippy::missing_safety_doc, reason = "generated C-ABI wrapper with null guards")]
        pub unsafe extern "C" fn $name(handle: *mut CanvasHandle, $($p)*) -> $ret {
            $($conv)*
            with_handle(handle, |$c| { $($body)* })
        }
    };
}
