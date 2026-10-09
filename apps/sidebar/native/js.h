// Values to JavaScript, and work done off the main thread that answers with a Promise.
#pragma once
#include <node_api.h>
#import <Foundation/Foundation.h>

/** A Foundation value (string, number, boolean, array, dictionary; anything else null) as JS. */
napi_value toJs(napi_env env, id value);
/** A Promise of what `block` returns (a value toJs takes; nil is null), run on a worker thread so
 *  main isn't held; `name` (static) names it in the log if it's slow. */
napi_value promiseOf(napi_env env, const char *name, id (^block)(void));
