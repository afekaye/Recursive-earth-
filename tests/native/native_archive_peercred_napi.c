#define _GNU_SOURCE
#include <node_api.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <errno.h>
#include <stdint.h>
#include <unistd.h>

static napi_value throw_errno(napi_env env, int error) {
  napi_value message, exception;
  const char *name = error == EBADF ? "EBADF" : "SO_PEERCRED";
  napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &message);
  napi_create_error(env, NULL, message, &exception);
  napi_throw(env, exception);
  return NULL;
}

static napi_value peer_credentials(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], result, value;
  int32_t fd = -1;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 1 || napi_get_value_int32(env, argv[0], &fd) != napi_ok || fd < 0) {
    napi_throw_type_error(env, "ERR_ARGUMENTS", "peerCredentials requires a connected Unix socket fd.");
    return NULL;
  }
  struct ucred credentials;
  socklen_t length = sizeof(credentials);
  if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &credentials, &length) != 0) return throw_errno(env, errno);
  if (length != sizeof(credentials) || credentials.pid <= 0) return throw_errno(env, EPROTO);

  napi_create_object(env, &result);
  napi_create_int32(env, (int32_t)credentials.pid, &value);
  napi_set_named_property(env, result, "pid", value);
  napi_create_uint32(env, (uint32_t)credentials.uid, &value);
  napi_set_named_property(env, result, "uid", value);
  napi_create_uint32(env, (uint32_t)credentials.gid, &value);
  napi_set_named_property(env, result, "gid", value);
  return result;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"peerCredentials", NULL, peer_credentials, NULL, NULL, NULL, napi_default, NULL}
  };
  napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
