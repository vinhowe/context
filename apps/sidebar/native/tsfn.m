#include <os/lock.h>
#include <stdlib.h>
#import "tsfn.h"

struct NativeTsfn {
  os_unfair_lock lock;
  napi_threadsafe_function fn;
  void (*onStop)(void);
};

static void cleanup(void *arg) {
  NativeTsfn *t = arg;
  if (t->onStop) t->onStop();
  os_unfair_lock_lock(&t->lock);
  napi_threadsafe_function fn = t->fn;
  t->fn = NULL;
  os_unfair_lock_unlock(&t->lock);
  if (fn) napi_release_threadsafe_function(fn, napi_tsfn_abort);
  // Intentionally retain `t` (24 bytes) for process lifetime so background threads calling
  // tsfnCall() during shutdown safely observe `fn == NULL` under `t->lock` without UAF.
}

NativeTsfn *tsfnCreate(napi_env env, napi_value jsCb, const char *name,
                       napi_threadsafe_function_call_js callJs, void (*onStop)(void)) {
  napi_value resourceName;
  if (napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &resourceName) != napi_ok) return NULL;
  napi_threadsafe_function fn = NULL;
  if (napi_create_threadsafe_function(env, jsCb, NULL, resourceName, 0, 1, NULL, NULL, NULL, callJs, &fn) != napi_ok) {
    return NULL;
  }
  napi_unref_threadsafe_function(env, fn);
  NativeTsfn *t = calloc(1, sizeof *t);
  if (!t) {
    napi_release_threadsafe_function(fn, napi_tsfn_abort);
    return NULL;
  }
  t->lock = OS_UNFAIR_LOCK_INIT;
  t->fn = fn;
  t->onStop = onStop;
  napi_add_env_cleanup_hook(env, cleanup, t);
  return t;
}

BOOL tsfnCall(NativeTsfn *t, void *data) {
  if (!t) return NO;
  napi_status status = napi_closing;
  os_unfair_lock_lock(&t->lock);
  if (t->fn) status = napi_call_threadsafe_function(t->fn, data, napi_tsfn_nonblocking);
  os_unfair_lock_unlock(&t->lock);
  return status == napi_ok;
}
