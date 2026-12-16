//go:build cshared

package main

/*
#include <stdint.h>
#include <stdlib.h>

typedef struct { void *ptr; size_t len; } cpa_buffer;
typedef int (*host_call)(void *, const char *, const uint8_t *, size_t, cpa_buffer *);
typedef void (*buffer_free)(void *, size_t);
typedef struct {
    uint32_t abi_version;
    void *ctx;
    host_call call;
    buffer_free free_buffer;
} cpa_host;
typedef struct {
    uint32_t abi_version;
    int (*call)(char *, uint8_t *, size_t, cpa_buffer *);
    buffer_free free_buffer;
    void (*shutdown)(void);
} cpa_plugin;

extern int suzuneCall(char *, uint8_t *, size_t, cpa_buffer *);
extern void suzuneFree(void *, size_t);
extern void suzuneShutdown(void);

static int register_plugin(cpa_host *host, cpa_plugin *plugin) {
    if (!host || !plugin || host->abi_version != 1 || !host->call || !host->free_buffer) return 1;
    plugin->abi_version = 1;
    plugin->call = suzuneCall;
    plugin->free_buffer = suzuneFree;
    plugin->shutdown = suzuneShutdown;
    return 0;
}
static int invoke_host(cpa_host host, const char *method, const uint8_t *body, size_t size, cpa_buffer *out) {
    return host.call(host.ctx, method, body, size, out);
}
static void free_host(cpa_host host, cpa_buffer out) {
    if (out.ptr) host.free_buffer(out.ptr, out.len);
}
*/
import "C"

import (
	"encoding/json"
	"errors"
	"sync/atomic"
	"unsafe"
)

const maxRPC = 8 << 20

var native atomic.Pointer[service]

//export cliproxy_plugin_init
func cliproxy_plugin_init(host *C.cpa_host, plugin *C.cpa_plugin) C.int {
	if status := C.register_plugin(host, plugin); status != 0 {
		return status
	}
	hostCopy := *host
	s := newService(func(method string, args any) (json.RawMessage, error) {
		body, err := json.Marshal(args)
		if err != nil {
			return nil, err
		}
		name := C.CString(method)
		defer C.free(unsafe.Pointer(name))
		input := C.CBytes(body)
		defer C.free(input)
		var out C.cpa_buffer
		status := C.invoke_host(hostCopy, name, (*C.uint8_t)(input), C.size_t(len(body)), &out)
		defer C.free_host(hostCopy, out)
		if status != 0 || out.ptr == nil || out.len == 0 || out.len > maxRPC {
			return nil, errors.New("CPA callback failed")
		}
		var result envelope
		if err := json.Unmarshal(C.GoBytes(out.ptr, C.int(out.len)), &result); err != nil || !result.OK {
			return nil, errors.New("CPA callback failed")
		}
		return result.Result, nil
	})
	s.statePath = resolveStatePath()
	if old := native.Swap(s); old != nil {
		old.logf("replacing previous plugin instance")
		old.stopSchedule()
	}
	return 0
}

//export suzuneCall
func suzuneCall(method *C.char, body *C.uint8_t, size C.size_t, out *C.cpa_buffer) C.int {
	s := native.Load()
	if s == nil || method == nil || out == nil || size > maxRPC || (body == nil && size > 0) {
		return 1
	}
	raw := s.dispatch(C.GoString(method), C.GoBytes(unsafe.Pointer(body), C.int(size)))
	out.ptr, out.len = C.CBytes(raw), C.size_t(len(raw))
	return 0
}

//export suzuneFree
func suzuneFree(buffer unsafe.Pointer, _ C.size_t) { C.free(buffer) }

//export suzuneShutdown
func suzuneShutdown() {
	if s := native.Swap(nil); s != nil {
		// The loop is canceled and given a bounded grace period so an in-flight
		// host callback cannot outlive the unload.
		s.stopSchedule()
	}
}
