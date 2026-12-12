#define _GNU_SOURCE
#include <node_api.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <poll.h>
#include <fcntl.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct {
  napi_env env;
  napi_async_work work;
  napi_deferred deferred;
  int listener_fd;
  int timeout_ms;
  int accepted_fd;
  int timed_out;
  int error;
  struct ucred credentials;
} accept_work_t;

static napi_value throw_errno(napi_env env, int error, const char *operation) {
  char message[160];
  snprintf(message, sizeof(message), "%s:%s", operation, strerror(error));
  napi_value text, exception;
  napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &text);
  napi_create_error(env, NULL, text, &exception);
  napi_throw(env, exception);
  return NULL;
}

static int get_int32(napi_env env, napi_value value, int32_t *out) {
  return napi_get_value_int32(env, value, out) == napi_ok;
}

static napi_value create_listener(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3], result;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 3) {
    napi_throw_type_error(env, "ERR_ARGUMENTS", "listen(path, mode, gid) requires three arguments");
    return NULL;
  }
  size_t path_len = 0;
  napi_get_value_string_utf8(env, argv[0], NULL, 0, &path_len);
  if (path_len == 0 || path_len >= sizeof(((struct sockaddr_un *)0)->sun_path)) {
    napi_throw_range_error(env, "ERR_PATH", "Unix socket path is empty or too long");
    return NULL;
  }
  char path[sizeof(((struct sockaddr_un *)0)->sun_path)];
  napi_get_value_string_utf8(env, argv[0], path, sizeof(path), &path_len);
  int32_t mode = 0, gid = -1;
  if (!get_int32(env, argv[1], &mode) || !get_int32(env, argv[2], &gid) ||
      mode < 0600 || mode > 0770 || gid < 0) {
    napi_throw_range_error(env, "ERR_ARGUMENTS", "mode and client group are invalid");
    return NULL;
  }

  /* Require a private parent directory: no group/other writer may replace
   * the bound socket while its access mode and group are being established. */
  char parent[sizeof(path)], base[sizeof(path)];
  memcpy(parent, path, path_len + 1);
  char *slash = strrchr(parent, '/');
  if (!slash || slash[1] == '\0') {
    napi_throw_type_error(env, "ERR_PATH", "socket path must have a parent and basename");
    return NULL;
  }
  snprintf(base, sizeof(base), "%s", slash + 1);
  if (slash == parent) slash[1] = '\0'; else *slash = '\0';
  int parent_fd = open(parent, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
  if (parent_fd < 0) return throw_errno(env, errno, "open_socket_parent");
  struct stat parent_stat;
  if (fstat(parent_fd, &parent_stat) != 0 || !S_ISDIR(parent_stat.st_mode) ||
      parent_stat.st_uid != geteuid() || (parent_stat.st_mode & 0022) != 0) {
    int error = errno ? errno : EPERM;
    close(parent_fd);
    return throw_errno(env, error, "socket_parent_not_private");
  }

  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0) { int error = errno; close(parent_fd); return throw_errno(env, error, "socket"); }
  struct sockaddr_un address;
  memset(&address, 0, sizeof(address));
  address.sun_family = AF_UNIX;
  memcpy(address.sun_path, path, path_len + 1);
  socklen_t address_len = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + path_len + 1);
  if (bind(fd, (struct sockaddr *)&address, address_len) != 0) {
    int error = errno; close(fd); close(parent_fd); return throw_errno(env, error, "bind");
  }
  struct stat before = {0}, after = {0};
  if (fstatat(parent_fd, base, &before, AT_SYMLINK_NOFOLLOW) != 0 ||
      !S_ISSOCK(before.st_mode) || before.st_uid != geteuid() ||
      fchownat(parent_fd, base, (uid_t)-1, (gid_t)gid, AT_SYMLINK_NOFOLLOW) != 0 ||
      fchmodat(parent_fd, base, (mode_t)mode, 0) != 0 ||
      fstatat(parent_fd, base, &after, AT_SYMLINK_NOFOLLOW) != 0 ||
      before.st_dev != after.st_dev || before.st_ino != after.st_ino ||
      !S_ISSOCK(after.st_mode) || after.st_uid != geteuid() ||
      after.st_gid != (gid_t)gid || (after.st_mode & 0777) != (mode_t)mode ||
      listen(fd, 64) != 0) {
    int error = errno ? errno : ESTALE;
    if (fstatat(parent_fd, base, &after, AT_SYMLINK_NOFOLLOW) == 0 &&
        before.st_ino != 0 && S_ISSOCK(after.st_mode) && before.st_dev == after.st_dev && before.st_ino == after.st_ino)
      unlinkat(parent_fd, base, 0);
    close(fd); close(parent_fd);
    return throw_errno(env, error, "configure_listener");
  }
  close(parent_fd);
  napi_create_int32(env, fd, &result);
  return result;
}

static napi_value adopt_listener(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], result; int32_t fd = -1;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 1 || !get_int32(env, argv[0], &fd) || fd < 0) {
    napi_throw_type_error(env, "ERR_ARGUMENTS", "adoptListener requires a valid fd");
    return NULL;
  }
  int type = 0, accepting = 0;
  socklen_t length = sizeof(int);
  if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &length) != 0 ||
      type != SOCK_STREAM ||
      getsockopt(fd, SOL_SOCKET, SO_ACCEPTCONN, &accepting, &length) != 0 ||
      accepting != 1) {
    napi_throw_type_error(env, "ERR_LISTENER", "fd is not a listening stream socket");
    return NULL;
  }
  struct sockaddr_un address; socklen_t address_len = sizeof(address);
  if (getsockname(fd, (struct sockaddr *)&address, &address_len) != 0 ||
      address.sun_family != AF_UNIX) {
    napi_throw_type_error(env, "ERR_LISTENER", "fd is not a Unix-domain listener");
    return NULL;
  }
  int flags = fcntl(fd, F_GETFD);
  if (flags < 0 || fcntl(fd, F_SETFD, flags | FD_CLOEXEC) != 0) return throw_errno(env, errno, "listener_cloexec");
  int status_flags = fcntl(fd, F_GETFL);
  if (status_flags < 0 || fcntl(fd, F_SETFL, status_flags | O_NONBLOCK) != 0) return throw_errno(env, errno, "listener_nonblock");
  napi_create_int32(env, fd, &result);
  return result;
}

static void execute_accept(napi_env env, void *data) {
  (void)env;
  accept_work_t *work = (accept_work_t *)data;
  struct pollfd pfd = { .fd = work->listener_fd, .events = POLLIN };
  int ready;
  do { ready = poll(&pfd, 1, work->timeout_ms); } while (ready < 0 && errno == EINTR);
  if (ready == 0) { work->timed_out = 1; return; }
  if (ready < 0) { work->error = errno; return; }
  work->accepted_fd = accept4(work->listener_fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
  if (work->accepted_fd < 0) { if (errno == EAGAIN || errno == EWOULDBLOCK) work->timed_out = 1; else work->error = errno; return; }
  socklen_t length = sizeof(work->credentials);
  if (getsockopt(work->accepted_fd, SOL_SOCKET, SO_PEERCRED, &work->credentials, &length) != 0 ||
      length != sizeof(work->credentials) || work->credentials.pid <= 0) {
    work->error = errno ? errno : EPROTO;
    close(work->accepted_fd);
    work->accepted_fd = -1;
  }
}

static void complete_accept(napi_env env, napi_status status, void *data) {
  accept_work_t *work = (accept_work_t *)data;
  if (status != napi_ok || work->error) {
    int error = work->error ? work->error : ECANCELED;
    napi_value message, exception;
    char text[128]; snprintf(text, sizeof(text), "accept_peer:%s", strerror(error));
    napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, NULL, message, &exception);
    napi_reject_deferred(env, work->deferred, exception);
  } else if (work->timed_out) {
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    napi_resolve_deferred(env, work->deferred, undefined);
  } else {
    napi_value result, value;
    napi_create_object(env, &result);
    napi_create_int32(env, work->accepted_fd, &value); napi_set_named_property(env, result, "fd", value);
    napi_create_int32(env, work->credentials.pid, &value); napi_set_named_property(env, result, "pid", value);
    napi_create_uint32(env, work->credentials.uid, &value); napi_set_named_property(env, result, "uid", value);
    napi_create_uint32(env, work->credentials.gid, &value); napi_set_named_property(env, result, "gid", value);
    napi_resolve_deferred(env, work->deferred, result);
    work->accepted_fd = -1; /* ownership transferred to JS */
  }
  if (work->accepted_fd >= 0) close(work->accepted_fd);
  napi_delete_async_work(env, work->work);
  free(work);
}

static napi_value accept_once(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], promise, resource_name;
  int32_t fd = -1, timeout = 250;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 2 || !get_int32(env, argv[0], &fd) || fd < 0 ||
      !get_int32(env, argv[1], &timeout) || timeout < 1 || timeout > 1000) {
    napi_throw_range_error(env, "ERR_ARGUMENTS", "acceptOnce(fd, timeoutMs) requires valid arguments");
    return NULL;
  }
  accept_work_t *work = calloc(1, sizeof(*work));
  if (!work) { napi_throw_error(env, "ERR_MEMORY", "allocation failed"); return NULL; }
  work->env = env; work->listener_fd = fd; work->timeout_ms = timeout; work->accepted_fd = -1;
  napi_create_promise(env, &work->deferred, &promise);
  napi_create_string_utf8(env, "archive-native-accept", NAPI_AUTO_LENGTH, &resource_name);
  napi_status created = napi_create_async_work(env, NULL, resource_name,
      execute_accept, complete_accept, work, &work->work);
  if (created != napi_ok) {
    napi_throw_error(env, "ERR_ACCEPT_CREATE", "unable to create native accept work");
    free(work);
    return NULL;
  }
  napi_status queued = napi_queue_async_work(env, work->work);
  if (queued != napi_ok) {
    napi_delete_async_work(env, work->work);
    napi_throw_error(env, "ERR_ACCEPT_QUEUE", "unable to queue native accept");
    free(work);
    return NULL;
  }
  return promise;
}

static napi_value close_fd(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; int32_t fd = -1;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 1 || !get_int32(env, argv[0], &fd) || fd < 0) {
    napi_throw_type_error(env, "ERR_ARGUMENTS", "close requires a valid fd"); return NULL;
  }
  if (close(fd) != 0) return throw_errno(env, errno, "close");
  napi_value undefined; napi_get_undefined(env, &undefined); return undefined;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"listen", NULL, create_listener, NULL, NULL, NULL, napi_default, NULL},
    {"adoptListener", NULL, adopt_listener, NULL, NULL, NULL, napi_default, NULL},
    {"acceptOnce", NULL, accept_once, NULL, NULL, NULL, napi_default, NULL},
    {"close", NULL, close_fd, NULL, NULL, NULL, napi_default, NULL}
  };
  napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
