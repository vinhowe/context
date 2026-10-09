// Values to JavaScript, and work done off the main thread that answers with a Promise (js.h).
#import "js.h"
#import "axloop.h"

napi_value toJs(napi_env env, id value) {
  napi_value out;
  if ([value isKindOfClass:[NSString class]]) {
    napi_create_string_utf8(env, [value UTF8String], NAPI_AUTO_LENGTH, &out);
  } else if ([value isKindOfClass:[NSNumber class]]) {
    if (CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) napi_get_boolean(env, [value boolValue], &out);
    else napi_create_double(env, [value doubleValue], &out);
  } else if ([value isKindOfClass:[NSArray class]]) {
    napi_create_array(env, &out);
    uint32_t i = 0;
    for (id item in value) napi_set_element(env, out, i++, toJs(env, item));
  } else if ([value isKindOfClass:[NSDictionary class]]) {
    napi_create_object(env, &out);
    for (NSString *k in value) napi_set_named_property(env, out, k.UTF8String, toJs(env, value[k]));
  } else {
    napi_get_null(env, &out);
  }
  return out;
}


/** A Promise's work: what to do (on a worker thread), its name, and what it found. */
typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  void *block;   // id (^)(void), retained
  void *result;  // id, retained
  const char *name;
} Job;

static void execute(napi_env env, void *data) {
  (void)env;
  Job *job = data;
  id (^block)(void) = (__bridge id (^)(void))job->block;
  @autoreleasepool {
    NSTimeInterval t0 = NSProcessInfo.processInfo.systemUptime;
    id out = block() ?: [NSNull null];
    NSTimeInterval took = NSProcessInfo.processInfo.systemUptime - t0;
    if (took >= kAXSlowSecs) wmNote([NSString stringWithFormat:@"slow %s %.0fms", job->name, took * 1000]);
    job->result = (__bridge_retained void *)out;
  }
}

static void complete(napi_env env, napi_status status, void *data) {
  Job *job = data;
  id result = job->result ? (__bridge_transfer id)job->result : [NSNull null];
  napi_value value;
  if (status == napi_ok) value = toJs(env, result);
  else napi_get_null(env, &value);
  napi_resolve_deferred(env, job->deferred, value);
  napi_delete_async_work(env, job->work);
  CFRelease(job->block);
  free(job);
}

napi_value promiseOf(napi_env env, const char *name, id (^block)(void)) {
  Job *job = calloc(1, sizeof *job);
  job->block = (__bridge_retained void *)[block copy];
  job->name = name;
  napi_value promise, resource;
  napi_create_promise(env, &job->deferred, &promise);
  napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &resource);
  napi_create_async_work(env, NULL, resource, execute, complete, job, &job->work);
  napi_queue_async_work(env, job->work);
  return promise;
}
