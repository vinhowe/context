// Lock-guarded N-API threadsafe function with automatic env-cleanup teardown.
// Every callback created via tsfnCreate() registers its own napi_add_env_cleanup_hook so Node
// shutdown stops observers, nulls the handle under os_unfair_lock, and aborts the TSFN before
// uv_mutex_t is destroyed — preventing SIGABRT in future native watchers.
#pragma once
#include <node_api.h>
#import <Foundation/Foundation.h>

typedef struct NativeTsfn NativeTsfn;

NativeTsfn *tsfnCreate(napi_env env, napi_value jsCb, const char *name,
                       napi_threadsafe_function_call_js callJs, void (*onStop)(void));
BOOL tsfnCall(NativeTsfn *t, void *data);
