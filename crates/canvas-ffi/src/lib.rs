//! Thin FFI boundary for the iPad Swift/Metal shell (`apps/canvas-ipad`).
//! Exposes a zero-copy C-ABI (`include/canvas_ffi.h`) with outer `catch_unwind` containment.

pub mod c_abi;
