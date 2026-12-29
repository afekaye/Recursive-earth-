#define _GNU_SOURCE
#include <node_api.h>
#include "native_dirfd_capability.h"

#include <errno.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <sys/types.h>
#include <sys/stat.h>

typedef struct { napi_ref dir_constructor; napi_ref file_constructor; } addon_state;

static const char *errno_name(int e) {
  switch (e) {
    case EACCES: return "EACCES"; case EBADF: return "EBADF";
    case EEXIST: return "EEXIST"; case EINVAL: return "EINVAL";
    case EIO: return "EIO"; case ELOOP: return "ELOOP";
    case ENOENT: return "ENOENT"; case ENOLCK: return "ENOLCK"; case ENOMEM: return "ENOMEM";
    case ENOSPC: return "ENOSPC"; case ENOTDIR: return "ENOTDIR"; case ENOTEMPTY: return "ENOTEMPTY";
    case ENOTSUP: return "ENOTSUP"; case EPERM: return "EPERM";
    case EXDEV: return "EXDEV"; case EBUSY: return "EBUSY"; case ESTALE: return "ESTALE";
    default: return "NATIVE_FS_ERROR";
  }
}

static napi_value throw_errno(napi_env env, int e, const char *operation) {
  char message[256];
  snprintf(message, sizeof(message), "%s: %s", operation, strerror(e));
  napi_throw_error(env, errno_name(e), message);
  return NULL;
}

static int get_string(napi_env env, napi_value value, char **out) {
  size_t length = 0;
  napi_status status = napi_get_value_string_utf8(env, value, NULL, 0, &length);
  if (status != napi_ok || length > 4096) return EINVAL;
  char *buffer = malloc(length + 1);
  if (!buffer) return ENOMEM;
  size_t copied = 0;
  status = napi_get_value_string_utf8(env, value, buffer, length + 1, &copied);
  if (status != napi_ok || copied != length || memchr(buffer, '\0', length) != NULL) { free(buffer); return EINVAL; }
  *out = buffer;
  return 0;
}

static int read_bigint_u64(napi_env env, napi_value value, uint64_t *out) {
  bool lossless = false;
  if (napi_get_value_bigint_uint64(env, value, out, &lossless) != napi_ok || !lossless) return EINVAL;
  return 0;
}
static int read_bigint_i64(napi_env env, napi_value value, int64_t *out) {
  bool lossless = false;
  if (napi_get_value_bigint_int64(env, value, out, &lossless) != napi_ok || !lossless) return EINVAL;
  return 0;
}

static napi_value wrap_dir(napi_env env, re_dir *dir) {
  napi_value ctor, external, instance;
  addon_state *state = NULL;
  if (napi_get_instance_data(env, (void **)&state) != napi_ok || !state ||
      napi_get_reference_value(env, state->dir_constructor, &ctor) != napi_ok ||
      napi_create_external(env, dir, NULL, NULL, &external) != napi_ok ||
      napi_new_instance(env, ctor, 1, &external, &instance) != napi_ok) {
    re_dir_close(dir); re_dir_destroy(dir);
    napi_throw_error(env, "NATIVE_WRAP_FAILED", "Unable to wrap native directory capability.");
    return NULL;
  }
  return instance;
}

static napi_value wrap_file(napi_env env, re_file *file) {
  napi_value ctor, external, instance;
  addon_state *state = NULL;
  if (napi_get_instance_data(env, (void **)&state) != napi_ok || !state ||
      napi_get_reference_value(env, state->file_constructor, &ctor) != napi_ok ||
      napi_create_external(env, file, NULL, NULL, &external) != napi_ok ||
      napi_new_instance(env, ctor, 1, &external, &instance) != napi_ok) {
    re_file_close(file); re_file_destroy(file);
    napi_throw_error(env, "NATIVE_WRAP_FAILED", "Unable to wrap native file capability.");
    return NULL;
  }
  return instance;
}

static void finalize_dir(napi_env env, void *data, void *hint) {
  (void)env; (void)hint;
  re_dir *dir = data;
  if (dir) { (void)re_dir_close(dir); (void)re_dir_destroy(dir); }
}
static void finalize_file(napi_env env, void *data, void *hint) {
  (void)env; (void)hint;
  re_file *file = data;
  if (file) { (void)re_file_close(file); (void)re_file_destroy(file); }
}

static napi_value dir_ctor(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL;
  if (argc != 1 || napi_get_value_external(env, argv[0], (void **)&dir) != napi_ok || !dir) {
    napi_throw_type_error(env, "ERR_INVALID_NATIVE_HANDLE", "Native directory handles are created by openTrusted/openChild only.");
    return NULL;
  }
  if (napi_wrap(env, self, dir, finalize_dir, NULL, NULL) != napi_ok) {
    napi_throw_error(env, "NATIVE_WRAP_FAILED", "Unable to attach native directory capability.");
    return NULL;
  }
  return self;
}

static napi_value file_ctor(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_file *file = NULL;
  if (argc != 1 || napi_get_value_external(env, argv[0], (void **)&file) != napi_ok || !file) {
    napi_throw_type_error(env, "ERR_INVALID_NATIVE_HANDLE", "Native file handles are created by directory methods only.");
    return NULL;
  }
  if (napi_wrap(env, self, file, finalize_file, NULL, NULL) != napi_ok) {
    napi_throw_error(env, "NATIVE_WRAP_FAILED", "Unable to attach native file capability.");
    return NULL;
  }
  return self;
}

static napi_value open_trusted(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "openTrusted requires one absolute path."); return NULL; }
  char *path = NULL; int rc = get_string(env, argv[0], &path);
  if (rc) return throw_errno(env, rc, "openTrusted");
  re_dir *dir = NULL; rc = re_dir_open_trusted(path, &dir); free(path);
  return rc ? throw_errno(env, rc, "openTrusted") : wrap_dir(env, dir);
}

static int read_archive_entry_identity(napi_env env, napi_value value, re_archive_entry_identity *out) {
  napi_value field;
  uint32_t mode, mtime_nsec, ctime_nsec;
  if (napi_get_named_property(env, value, "dev64", &field) != napi_ok || read_bigint_u64(env, field, &out->dev) != 0 ||
      napi_get_named_property(env, value, "ino64", &field) != napi_ok || read_bigint_u64(env, field, &out->ino) != 0 ||
      napi_get_named_property(env, value, "size64", &field) != napi_ok || read_bigint_i64(env, field, &out->size) != 0 ||
      napi_get_named_property(env, value, "mode", &field) != napi_ok || napi_get_value_uint32(env, field, &mode) != napi_ok ||
      napi_get_named_property(env, value, "mtimeSec64", &field) != napi_ok || read_bigint_i64(env, field, &out->mtime_sec) != 0 ||
      napi_get_named_property(env, value, "mtimeNsec", &field) != napi_ok || napi_get_value_uint32(env, field, &mtime_nsec) != napi_ok ||
      napi_get_named_property(env, value, "ctimeSec64", &field) != napi_ok || read_bigint_i64(env, field, &out->ctime_sec) != 0 ||
      napi_get_named_property(env, value, "ctimeNsec", &field) != napi_ok || napi_get_value_uint32(env, field, &ctime_nsec) != napi_ok ||
      out->dev > UINT64_MAX || out->ino > UINT64_MAX || out->size < 0 ||
      mtime_nsec >= 1000000000U || ctime_nsec >= 1000000000U) return EINVAL;
  out->mode = mode; out->mtime_nsec = mtime_nsec; out->ctime_nsec = ctime_nsec;
  return 0;
}

static napi_value dir_open_child_archive(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *parent = NULL; napi_unwrap(env, self, (void **)&parent);
  if (!parent || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "openChildArchive requires a name and expected entry metadata."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  re_archive_entry_identity expected;
  if (!rc) rc = read_archive_entry_identity(env, argv[1], &expected);
  re_dir *child = NULL;
  if (!rc) rc = re_dir_open_child_archive(parent, name, &expected, &child);
  free(name);
  return rc ? throw_errno(env, rc, "openChildArchive") : wrap_dir(env, child);
}

static napi_value dir_open_read_archive(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *parent = NULL; napi_unwrap(env, self, (void **)&parent);
  if (!parent || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "openReadArchive requires a name and expected entry metadata."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  re_archive_entry_identity expected;
  if (!rc) rc = read_archive_entry_identity(env, argv[1], &expected);
  re_file *file = NULL;
  if (!rc) rc = re_dir_open_read_archive(parent, name, &expected, &file);
  free(name);
  return rc ? throw_errno(env, rc, "openReadArchive") : wrap_file(env, file);
}

static napi_value dir_open_child(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *parent = NULL; napi_unwrap(env, self, (void **)&parent);
  if (!parent || argc != 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "openChild requires a child name."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (rc) return throw_errno(env, rc, "openChild");
  re_dir *child = NULL; rc = re_dir_open_child(parent, name, &child); free(name);
  return rc ? throw_errno(env, rc, "openChild") : wrap_dir(env, child);
}

static napi_value dir_mkdir(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc < 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "mkdir requires a child name."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (rc) return throw_errno(env, rc, "mkdir");
  uint32_t mode = 0700; if (argc > 1) napi_get_value_uint32(env, argv[1], &mode);
  rc = re_dir_mkdir(dir, name, (mode_t)mode); free(name);
  if (rc) return throw_errno(env, rc, "mkdir");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_create_exclusive(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc < 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "createExclusive requires a child name."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (rc) return throw_errno(env, rc, "createExclusive");
  uint32_t mode = 0600; if (argc > 1) napi_get_value_uint32(env, argv[1], &mode);
  re_file *file = NULL; rc = re_dir_create_exclusive(dir, name, (mode_t)mode, &file); free(name);
  return rc ? throw_errno(env, rc, "createExclusive") : wrap_file(env, file);
}

static napi_value dir_open_lock(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "openLock requires a lock filename."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (rc) return throw_errno(env, rc, "openLock");
  re_file *file = NULL; rc = re_dir_open_lock(dir, name, &file); free(name);
  return rc ? throw_errno(env, rc, "openLock") : wrap_file(env, file);
}

static napi_value dir_open_read(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "openRead requires a child name."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (rc) return throw_errno(env, rc, "openRead");
  re_file *file = NULL; rc = re_dir_open_read(dir, name, &file); free(name);
  return rc ? throw_errno(env, rc, "openRead") : wrap_file(env, file);
}

static napi_value dir_assert_entry_identity(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; re_file *file = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "assertEntryIdentity requires a name and pinned file capability."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (rc) return throw_errno(env, rc, "assert entry identity");
  napi_unwrap(env, argv[1], (void **)&file);
  if (!file) { free(name); napi_throw_type_error(env, "ERR_NATIVE_HANDLE", "Invalid pinned file capability."); return NULL; }
  rc = re_dir_assert_file_identity(dir, name, file); free(name);
  if (rc) return throw_errno(env, rc, "assert entry identity");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_publish(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc < 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "publish requires staged and target names."); return NULL; }
  char *staged = NULL, *target = NULL; int rc = get_string(env, argv[0], &staged);
  if (!rc) rc = get_string(env, argv[1], &target);
  bool no_replace = false; if (argc > 2) napi_get_value_bool(env, argv[2], &no_replace);
  if (!rc) rc = re_dir_publish(dir, staged, target, no_replace ? 1 : 0);
  free(staged); free(target);
  if (rc) return throw_errno(env, rc, "publish");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_publish_between(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value argv[4], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *source = NULL, *target_dir = NULL;
  napi_unwrap(env, self, (void **)&source);
  if (argc < 3 || !source) {
    napi_throw_type_error(env, "ERR_ARGUMENTS", "publishBetween requires staged name, target directory capability, and target name.");
    return NULL;
  }
  napi_unwrap(env, argv[1], (void **)&target_dir);
  if (!target_dir) {
    napi_throw_type_error(env, "ERR_ARGUMENTS", "publishBetween requires a native target directory capability.");
    return NULL;
  }
  char *staged = NULL, *target = NULL;
  int rc = get_string(env, argv[0], &staged);
  if (!rc) rc = get_string(env, argv[2], &target);
  bool no_replace = true;
  if (argc > 3 && napi_get_value_bool(env, argv[3], &no_replace) != napi_ok) rc = EINVAL;
  if (!rc) rc = re_dir_publish_between(source, staged, target_dir, target, no_replace ? 1 : 0);
  free(staged); free(target);
  if (rc) return throw_errno(env, rc, "publishBetween");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_publish_file_between(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value argv[5], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *source = NULL, *target_dir = NULL; re_file *identity_file = NULL;
  napi_unwrap(env, self, (void **)&source);
  if (argc < 4 || !source) { napi_throw_type_error(env, "ERR_ARGUMENTS", "publishFileBetween requires source name, pinned file, target directory and target name."); return NULL; }
  char *source_name = NULL, *target_name = NULL;
  int rc = get_string(env, argv[0], &source_name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&identity_file);
  if (!rc && !identity_file) rc = EINVAL;
  if (!rc) napi_unwrap(env, argv[2], (void **)&target_dir);
  if (!rc && !target_dir) rc = EINVAL;
  if (!rc) rc = get_string(env, argv[3], &target_name);
  bool no_replace = true;
  if (!rc && argc > 4 && napi_get_value_bool(env, argv[4], &no_replace) != napi_ok) rc = EINVAL;
  if (!rc) rc = re_dir_publish_file_between(source, source_name, identity_file, target_dir, target_name, no_replace ? 1 : 0);
  free(source_name); free(target_name);
  if (rc) return throw_errno(env, rc, "publishFileBetween");
  napi_value result; napi_get_undefined(env, &result); return result;
}



static int read_entry_identity(napi_env env, napi_value value, re_entry_identity *out) {
  napi_value field;
  uint32_t mode, mtime_nsec, ctime_nsec, identity_version;
  if (napi_get_named_property(env, value, "identityVersion", &field) != napi_ok ||
      napi_get_value_uint32(env, field, &identity_version) != napi_ok || identity_version != 3 ||
      napi_get_named_property(env, value, "dev64", &field) != napi_ok || read_bigint_u64(env, field, &out->dev) != 0 ||
      napi_get_named_property(env, value, "ino64", &field) != napi_ok || read_bigint_u64(env, field, &out->ino) != 0 ||
      napi_get_named_property(env, value, "size64", &field) != napi_ok || read_bigint_i64(env, field, &out->size) != 0 ||
      napi_get_named_property(env, value, "mode", &field) != napi_ok || napi_get_value_uint32(env, field, &mode) != napi_ok ||
      napi_get_named_property(env, value, "mtimeSec64", &field) != napi_ok || read_bigint_i64(env, field, &out->mtime_sec) != 0 ||
      napi_get_named_property(env, value, "mtimeNsec", &field) != napi_ok || napi_get_value_uint32(env, field, &mtime_nsec) != napi_ok ||
      napi_get_named_property(env, value, "ctimeSec64", &field) != napi_ok || read_bigint_i64(env, field, &out->ctime_sec) != 0 ||
      napi_get_named_property(env, value, "ctimeNsec", &field) != napi_ok || napi_get_value_uint32(env, field, &ctime_nsec) != napi_ok ||
      out->size < 0 || mtime_nsec >= 1000000000U || ctime_nsec >= 1000000000U) return EINVAL;
  out->mode = mode; out->mtime_nsec = mtime_nsec; out->ctime_nsec = ctime_nsec;
  return 0;
}

static napi_value dir_list_entries(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  re_dir_entry *entries = NULL; size_t count = 0;
  int rc = dir ? re_dir_list_entries(dir, &entries, &count) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory entry metadata enumeration");
  napi_value result;
  if (napi_create_array_with_length(env, count, &result) != napi_ok) {
    re_dir_entries_free(entries, count);
    napi_throw_error(env, "NATIVE_RESULT_FAILED", "Unable to allocate directory metadata result.");
    return NULL;
  }
  for (size_t i = 0; i < count; ++i) {
    const struct stat *st = &entries[i].metadata;
    napi_value item, value;
    const char *type = S_ISREG(st->st_mode) ? "file" : S_ISDIR(st->st_mode) ? "directory" :
      S_ISLNK(st->st_mode) ? "symlink" : "other";
    napi_create_object(env, &item);
    napi_create_uint32(env, 3, &value); napi_set_named_property(env, item, "identityVersion", value);
    napi_create_string_utf8(env, entries[i].name, NAPI_AUTO_LENGTH, &value); napi_set_named_property(env, item, "name", value);
    napi_create_string_utf8(env, type, NAPI_AUTO_LENGTH, &value); napi_set_named_property(env, item, "type", value);
    napi_create_double(env, (double)st->st_dev, &value); napi_set_named_property(env, item, "dev", value);
    napi_create_double(env, (double)st->st_ino, &value); napi_set_named_property(env, item, "ino", value);
    napi_create_double(env, (double)st->st_size, &value); napi_set_named_property(env, item, "size", value);
    napi_create_bigint_uint64(env, (uint64_t)st->st_dev, &value); napi_set_named_property(env, item, "dev64", value);
    napi_create_bigint_uint64(env, (uint64_t)st->st_ino, &value); napi_set_named_property(env, item, "ino64", value);
    napi_create_bigint_int64(env, (int64_t)st->st_size, &value); napi_set_named_property(env, item, "size64", value);
    napi_create_uint32(env, (uint32_t)st->st_mode, &value); napi_set_named_property(env, item, "mode", value);
    napi_create_double(env, (double)st->st_mtim.tv_sec * 1000.0 + (double)st->st_mtim.tv_nsec / 1000000.0, &value);
    napi_set_named_property(env, item, "mtimeMs", value);
    napi_create_double(env, (double)st->st_ctim.tv_sec * 1000.0 + (double)st->st_ctim.tv_nsec / 1000000.0, &value);
    napi_set_named_property(env, item, "ctimeMs", value);
    napi_create_double(env, (double)st->st_mtim.tv_sec, &value); napi_set_named_property(env, item, "mtimeSec", value);
    napi_create_uint32(env, (uint32_t)st->st_mtim.tv_nsec, &value); napi_set_named_property(env, item, "mtimeNsec", value);
    napi_create_double(env, (double)st->st_ctim.tv_sec, &value); napi_set_named_property(env, item, "ctimeSec", value);
    napi_create_uint32(env, (uint32_t)st->st_ctim.tv_nsec, &value); napi_set_named_property(env, item, "ctimeNsec", value);
    napi_create_bigint_int64(env, (int64_t)st->st_mtim.tv_sec, &value); napi_set_named_property(env, item, "mtimeSec64", value);
    napi_create_bigint_int64(env, (int64_t)st->st_ctim.tv_sec, &value); napi_set_named_property(env, item, "ctimeSec64", value);
    napi_set_element(env, result, (uint32_t)i, item);
  }
  re_dir_entries_free(entries, count);
  return result;
}

static napi_value dir_assert_child_archive_identity(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *parent = NULL, *child = NULL; napi_unwrap(env, self, (void **)&parent);
  if (!parent || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "assertChildArchiveIdentity requires a name and pinned child directory."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&child);
  if (!rc && !child) rc = EINVAL;
  if (!rc) rc = re_dir_assert_child_archive_identity(parent, name, child);
  free(name);
  if (rc) return throw_errno(env, rc, "assertChildArchiveIdentity");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_assert_archive_entry_identity(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; re_file *file = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "assertArchiveEntryIdentity requires a name and pinned file capability."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&file);
  if (!rc && !file) rc = EINVAL;
  if (!rc) rc = re_dir_assert_archive_file_identity(dir, name, file);
  free(name);
  if (rc) return throw_errno(env, rc, "assertArchiveEntryIdentity");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_assert_child_identity(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *parent = NULL, *child = NULL; napi_unwrap(env, self, (void **)&parent);
  if (!parent || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "assertChildIdentity requires a name and pinned child directory."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&child);
  if (!rc && !child) rc = EINVAL;
  if (!rc) rc = re_dir_assert_child_identity(parent, name, child);
  free(name);
  if (rc) return throw_errno(env, rc, "child directory entry identity assertion");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_assert_identity(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  re_entry_identity expected;
  int rc = (!dir || argc != 1) ? EINVAL : read_entry_identity(env, argv[0], &expected);
  if (!rc) rc = re_dir_assert_identity(dir, &expected);
  if (rc) return throw_errno(env, rc, "directory identity assertion");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value file_assert_identity(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  re_entry_identity expected;
  int rc = (!file || argc != 1) ? EINVAL : read_entry_identity(env, argv[0], &expected);
  if (!rc) rc = re_file_assert_identity(file, &expected);
  if (rc) return throw_errno(env, rc, "file identity assertion");
  napi_value result; napi_get_undefined(env, &result); return result;
}


static napi_value dir_list(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  char **names = NULL; size_t count = 0;
  int rc = dir ? re_dir_list(dir, &names, &count) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory list");
  napi_value result; napi_create_array_with_length(env, count, &result);
  for (size_t i = 0; i < count; ++i) {
    napi_value item; napi_create_string_utf8(env, names[i], NAPI_AUTO_LENGTH, &item);
    napi_set_element(env, result, (uint32_t)i, item);
  }
  re_dir_list_free(names, count);
  return result;
}

static napi_value dir_unlink(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "unlink requires a child name."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) rc = re_dir_unlink(dir, name);
  free(name);
  if (rc) return throw_errno(env, rc, "unlink");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_rmdir(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 1) { napi_throw_type_error(env, "ERR_ARGUMENTS", "rmdir requires a child name."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) rc = re_dir_rmdir(dir, name);
  free(name);
  if (rc) return throw_errno(env, rc, "rmdir");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value pinned_remove_outcome_value(napi_env env, re_pinned_remove_outcome outcome) {
  const char *value = outcome == RE_PINNED_REMOVED ? "removed" :
    outcome == RE_PINNED_STALE ? "stale" :
    outcome == RE_PINNED_ABSENT ? "absent" : "uncertain";
  napi_value result;
  napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &result);
  return result;
}

static napi_value dir_unlink_pinned(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; re_file *file = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "unlinkPinned requires a name and pinned file capability."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&file);
  if (!rc && !file) rc = EINVAL;
  re_pinned_remove_outcome outcome = RE_PINNED_UNCERTAIN;
  if (!rc) rc = re_dir_unlink_pinned(dir, name, file, &outcome);
  free(name);
  if (rc) return throw_errno(env, rc, "unlinkPinned");
  return pinned_remove_outcome_value(env, outcome);
}

static napi_value dir_rmdir_pinned(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; re_dir *child = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "rmdirPinned requires a name and pinned child directory."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&child);
  if (!rc && !child) rc = EINVAL;
  re_pinned_remove_outcome outcome = RE_PINNED_UNCERTAIN;
  if (!rc) rc = re_dir_rmdir_pinned(dir, name, child, &outcome);
  free(name);
  if (rc) return throw_errno(env, rc, "rmdirPinned");
  return pinned_remove_outcome_value(env, outcome);
}


static napi_value pinned_move_outcome_value(napi_env env, re_pinned_move_outcome outcome) {
  const char *value = outcome == RE_PINNED_MOVE_MOVED ? "moved" :
    outcome == RE_PINNED_MOVE_STALE ? "stale" :
    outcome == RE_PINNED_MOVE_ABSENT ? "absent" : "uncertain";
  napi_value result; napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &result); return result;
}
static napi_value dir_move_pinned_to_tombstone(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; re_file *file = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 3) { napi_throw_type_error(env, "ERR_ARGUMENTS", "movePinnedToTombstone requires source name, tombstone name and pinned file."); return NULL; }
  char *name = NULL, *tombstone = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) rc = get_string(env, argv[1], &tombstone);
  if (!rc) napi_unwrap(env, argv[2], (void **)&file);
  if (!rc && !file) rc = EINVAL;
  re_pinned_move_outcome outcome = RE_PINNED_MOVE_UNCERTAIN;
  if (!rc) rc = re_dir_move_pinned_to_tombstone(dir, name, tombstone, file, &outcome);
  free(name); free(tombstone);
  if (rc) return throw_errno(env, rc, "movePinnedToTombstone");
  return pinned_move_outcome_value(env, outcome);
}
static napi_value dir_move_directory_to_tombstone(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL, *child = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 3) { napi_throw_type_error(env, "ERR_ARGUMENTS", "moveDirectoryToTombstone requires source name, tombstone name and pinned directory."); return NULL; }
  char *name = NULL, *tombstone = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) rc = get_string(env, argv[1], &tombstone);
  if (!rc) napi_unwrap(env, argv[2], (void **)&child);
  if (!rc && !child) rc = EINVAL;
  re_pinned_move_outcome outcome = RE_PINNED_MOVE_UNCERTAIN;
  if (!rc) rc = re_dir_move_directory_to_tombstone(dir, name, tombstone, child, &outcome);
  free(name); free(tombstone);
  if (rc) return throw_errno(env, rc, "moveDirectoryToTombstone");
  return pinned_move_outcome_value(env, outcome);
}
static napi_value dir_unlink_pinned_tombstone(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL; re_file *file = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "unlinkPinnedTombstone requires tombstone name and pinned file."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&file);
  if (!rc && !file) rc = EINVAL;
  re_pinned_remove_outcome outcome = RE_PINNED_UNCERTAIN;
  if (!rc) rc = re_dir_unlink_pinned_tombstone(dir, name, file, &outcome);
  free(name);
  if (rc) return throw_errno(env, rc, "unlinkPinnedTombstone");
  return pinned_remove_outcome_value(env, outcome);
}
static napi_value dir_rmdir_pinned_tombstone(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_dir *dir = NULL, *child = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir || argc != 2) { napi_throw_type_error(env, "ERR_ARGUMENTS", "rmdirPinnedTombstone requires tombstone name and pinned directory."); return NULL; }
  char *name = NULL; int rc = get_string(env, argv[0], &name);
  if (!rc) napi_unwrap(env, argv[1], (void **)&child);
  if (!rc && !child) rc = EINVAL;
  re_pinned_remove_outcome outcome = RE_PINNED_UNCERTAIN;
  if (!rc) rc = re_dir_rmdir_pinned_tombstone(dir, name, child, &outcome);
  free(name);
  if (rc) return throw_errno(env, rc, "rmdirPinnedTombstone");
  return pinned_remove_outcome_value(env, outcome);
}

static napi_value dir_get_mount_identity_v4(napi_env env, napi_callback_info info) {
  napi_value self;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL;
  napi_unwrap(env, self, (void **)&dir);
  re_mount_identity_v4 identity;
  int rc = dir ? re_dir_get_mount_identity_v4(dir, &identity) : EINVAL;
  if (rc) return throw_errno(env, rc, "STATX_MNT_ID_UNIQUE participant identity");
  napi_value result, value;
  if (napi_create_object(env, &result) != napi_ok ||
      napi_create_uint32(env, identity.identity_abi_version, &value) != napi_ok ||
      napi_set_named_property(env, result, "identityAbiVersion", value) != napi_ok ||
      napi_create_bigint_uint64(env, identity.mnt_id_unique, &value) != napi_ok ||
      napi_set_named_property(env, result, "mntIdUnique", value) != napi_ok ||
      napi_get_boolean(env, (identity.flags & RE_MOUNT_ID_UNIQUE_VALID) != 0, &value) != napi_ok ||
      napi_set_named_property(env, result, "mntIdUniqueValid", value) != napi_ok) {
    napi_throw_error(env, "NATIVE_RESULT_FAILED", "Unable to serialize v4 mount identity.");
    return NULL;
  }
  return result;
}


static napi_value dir_get_directory_identity_v5(napi_env env, napi_callback_info info) {
  napi_value self;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL;
  napi_unwrap(env, self, (void **)&dir);
  re_directory_identity_v5 identity;
  int rc = dir ? re_dir_get_directory_identity_v5(dir, &identity) : EINVAL;
  if (rc) return throw_errno(env, rc, "descriptor-bound participant directory identity v5");
  napi_value result, value;
  if (napi_create_object(env, &result) != napi_ok ||
      napi_create_uint32(env, identity.identity_abi_version, &value) != napi_ok ||
      napi_set_named_property(env, result, "identityAbiVersion", value) != napi_ok ||
      napi_create_bigint_uint64(env, identity.dev, &value) != napi_ok ||
      napi_set_named_property(env, result, "dev64", value) != napi_ok ||
      napi_create_bigint_uint64(env, identity.ino, &value) != napi_ok ||
      napi_set_named_property(env, result, "ino64", value) != napi_ok ||
      napi_create_uint32(env, identity.mode, &value) != napi_ok ||
      napi_set_named_property(env, result, "mode", value) != napi_ok ||
      napi_create_uint32(env, identity.uid, &value) != napi_ok ||
      napi_set_named_property(env, result, "uid", value) != napi_ok ||
      napi_create_uint32(env, identity.gid, &value) != napi_ok ||
      napi_set_named_property(env, result, "gid", value) != napi_ok ||
      napi_get_boolean(env, (identity.flags & RE_DIRECTORY_IDENTITY_VALID) != 0, &value) != napi_ok ||
      napi_set_named_property(env, result, "identityValid", value) != napi_ok) {
    napi_throw_error(env, "NATIVE_RESULT_FAILED", "Unable to serialize v5 participant directory identity.");
    return NULL;
  }
  return result;
}

static napi_value dir_assert_private(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  int rc = dir ? re_dir_assert_private(dir) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory service-private validation");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_lock_exclusive(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  int rc = dir ? re_dir_lock_exclusive(dir) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory-inode exclusive lock");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_assert_locked(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  int rc = dir ? re_dir_assert_locked(dir) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory-inode lock assertion");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_unlock(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  int rc = dir ? re_dir_unlock(dir) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory-inode lock release");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_sync(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  int rc = dir ? re_dir_sync(dir) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory sync");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value dir_close(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  int rc = dir ? re_dir_close(dir) : EINVAL;
  if (rc) return throw_errno(env, rc, "directory close");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value file_write(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  bool is_buffer = false; if (argc == 1) napi_is_buffer(env, argv[0], &is_buffer);
  if (!file || argc != 1 || !is_buffer) { napi_throw_type_error(env, "ERR_ARGUMENTS", "write requires a Buffer."); return NULL; }
  void *data = NULL; size_t length = 0; napi_get_buffer_info(env, argv[0], &data, &length);
  size_t written = 0; int rc = re_file_write(file, data, length, &written);
  if (rc) return throw_errno(env, rc, "file write");
  napi_value result; napi_create_double(env, (double)written, &result); return result;
}

static napi_value file_read(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self; napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  uint32_t capacity = 0;
  if (!file || argc != 1 || napi_get_value_uint32(env, argv[0], &capacity) != napi_ok || capacity > 128 * 1024 * 1024) {
    napi_throw_range_error(env, "ERR_READ_LIMIT", "read requires a maximum between 0 and 128 MiB.");
    return NULL;
  }
  void *buffer = malloc(capacity ? capacity : 1);
  if (!buffer) return throw_errno(env, ENOMEM, "file read");
  size_t count = 0; int rc = re_file_read(file, buffer, capacity, &count);
  if (rc) { free(buffer); return throw_errno(env, rc, "file read"); }
  napi_value result; napi_create_buffer_copy(env, count, buffer, NULL, &result); free(buffer); return result;
}

static napi_value file_assert_unchanged(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  int rc = file ? re_file_assert_unchanged(file) : EINVAL;
  if (rc) return throw_errno(env, rc, "assert file unchanged");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value file_sync(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  int rc = file ? re_file_sync(file) : EINVAL;
  if (rc) return throw_errno(env, rc, "file sync");
  napi_value result; napi_get_undefined(env, &result); return result;
}

static napi_value file_close(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  int rc = file ? re_file_close(file) : EINVAL;
  if (rc) return throw_errno(env, rc, "file close");
  napi_value result; napi_get_undefined(env, &result); return result;
}


typedef enum { ASYNC_WRITE, ASYNC_READ, ASYNC_READ_AT, ASYNC_FILE_SYNC, ASYNC_DIR_SYNC, ASYNC_FILE_CLOSE, ASYNC_DIR_CLOSE, ASYNC_DIR_OPEN_CHILD, ASYNC_DIR_MKDIR, ASYNC_DIR_CREATE, ASYNC_DIR_OPEN_READ, ASYNC_DIR_PUBLISH, ASYNC_DIR_UNLINK, ASYNC_DIR_RMDIR, ASYNC_DIR_LIST, ASYNC_OPEN_TRUSTED } async_kind;
typedef struct {
  async_kind kind;
  re_file *file;
  re_dir *dir;
  unsigned char *buffer;
  size_t length;
  size_t transferred;
  off_t offset;
  char *name1;
  char *name2;
  mode_t mode;
  int flag;
  char **names;
  size_t name_count;
  re_dir *new_dir;
  re_file *new_file;
  int rc;
  napi_ref owner_ref;
  napi_async_work work;
  napi_deferred deferred;
} async_request;

static void async_execute(napi_env env, void *data) {
  (void)env;
  async_request *r = data;
  switch (r->kind) {
    case ASYNC_WRITE:
      r->rc = re_file_write(r->file, r->buffer, r->length, &r->transferred);
      break;
    case ASYNC_READ:
      r->rc = re_file_read(r->file, r->buffer, r->length, &r->transferred);
      break;
    case ASYNC_READ_AT:
      r->rc = re_file_read_at(r->file, r->offset, r->buffer, r->length, &r->transferred);
      break;
    case ASYNC_FILE_SYNC:
      r->rc = re_file_sync(r->file);
      break;
    case ASYNC_DIR_SYNC:
      r->rc = re_dir_sync(r->dir);
      break;
    case ASYNC_FILE_CLOSE:
      r->rc = re_file_close(r->file);
      break;
    case ASYNC_DIR_CLOSE:
      r->rc = re_dir_close(r->dir);
      break;
    case ASYNC_DIR_OPEN_CHILD:
      r->rc = re_dir_open_child(r->dir, r->name1, &r->new_dir);
      break;
    case ASYNC_DIR_MKDIR:
      r->rc = re_dir_mkdir(r->dir, r->name1, r->mode);
      break;
    case ASYNC_DIR_CREATE:
      r->rc = re_dir_create_exclusive(r->dir, r->name1, r->mode, &r->new_file);
      break;
    case ASYNC_DIR_OPEN_READ:
      r->rc = re_dir_open_read(r->dir, r->name1, &r->new_file);
      break;
    case ASYNC_DIR_PUBLISH:
      r->rc = re_dir_publish(r->dir, r->name1, r->name2, r->flag);
      break;
    case ASYNC_DIR_UNLINK:
      r->rc = re_dir_unlink(r->dir, r->name1);
      break;
    case ASYNC_DIR_RMDIR:
      r->rc = re_dir_rmdir(r->dir, r->name1);
      break;
    case ASYNC_DIR_LIST:
      r->rc = re_dir_list(r->dir, &r->names, &r->name_count);
      break;
    case ASYNC_OPEN_TRUSTED:
      r->rc = re_dir_open_trusted(r->name1, &r->new_dir);
      break;
  }
}

static const char *async_kind_label(async_kind kind) {
  switch (kind) {
    case ASYNC_WRITE: return "write";
    case ASYNC_READ: return "read";
    case ASYNC_READ_AT: return "read-at";
    case ASYNC_FILE_SYNC: return "file-sync";
    case ASYNC_DIR_SYNC: return "directory-sync";
    case ASYNC_FILE_CLOSE: return "file-close";
    case ASYNC_DIR_CLOSE: return "directory-close";
    case ASYNC_DIR_OPEN_CHILD: return "open-child";
    case ASYNC_DIR_MKDIR: return "mkdir";
    case ASYNC_DIR_CREATE: return "create-exclusive";
    case ASYNC_DIR_OPEN_READ: return "open-read";
    case ASYNC_DIR_PUBLISH: return "publish";
    case ASYNC_DIR_UNLINK: return "unlink";
    case ASYNC_DIR_RMDIR: return "rmdir";
    case ASYNC_DIR_LIST: return "list";
    case ASYNC_OPEN_TRUSTED: return "open-trusted-root";
  }
  return "unknown";
}

static void async_complete(napi_env env, napi_status status, void *data) {
  async_request *r = data;
  if (status != napi_ok && !r->rc) r->rc = ECANCELED;
  if (r->rc) {
    napi_value message, error, code;
    char text[256];
    snprintf(text, sizeof(text), "asynchronous native operation (%s): %s", async_kind_label(r->kind), strerror(r->rc));
    napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, NULL, message, &error);
    napi_create_string_utf8(env, errno_name(r->rc), NAPI_AUTO_LENGTH, &code);
    napi_set_named_property(env, error, "code", code);
    napi_reject_deferred(env, r->deferred, error);
  } else {
    napi_value result;
    if (r->kind == ASYNC_WRITE) {
      napi_create_double(env, (double)r->transferred, &result);
    } else if (r->kind == ASYNC_READ || r->kind == ASYNC_READ_AT) {
      napi_create_buffer_copy(env, r->transferred, r->buffer, NULL, &result);
    } else if (r->kind == ASYNC_DIR_OPEN_CHILD || r->kind == ASYNC_OPEN_TRUSTED) {
      result = wrap_dir(env, r->new_dir);
      r->new_dir = NULL;
      if (!result) {
        napi_value exception;
        if (napi_get_and_clear_last_exception(env, &exception) == napi_ok)
          napi_reject_deferred(env, r->deferred, exception);
      } else napi_resolve_deferred(env, r->deferred, result);
      goto async_cleanup;
    } else if (r->kind == ASYNC_DIR_CREATE || r->kind == ASYNC_DIR_OPEN_READ) {
      result = wrap_file(env, r->new_file);
      r->new_file = NULL;
      if (!result) {
        napi_value exception;
        if (napi_get_and_clear_last_exception(env, &exception) == napi_ok)
          napi_reject_deferred(env, r->deferred, exception);
      } else napi_resolve_deferred(env, r->deferred, result);
      goto async_cleanup;
    } else if (r->kind == ASYNC_DIR_LIST) {
      napi_create_array_with_length(env, r->name_count, &result);
      for (size_t i = 0; i < r->name_count; ++i) {
        napi_value item;
        napi_create_string_utf8(env, r->names[i], NAPI_AUTO_LENGTH, &item);
        napi_set_element(env, result, (uint32_t)i, item);
      }
      napi_resolve_deferred(env, r->deferred, result);
      goto async_cleanup;
    } else {
      napi_get_undefined(env, &result);
    }
    napi_resolve_deferred(env, r->deferred, result);
  }
async_cleanup:
  if (r->new_dir) { (void)re_dir_close(r->new_dir); (void)re_dir_destroy(r->new_dir); }
  if (r->new_file) { (void)re_file_close(r->new_file); (void)re_file_destroy(r->new_file); }
  if (r->names) re_dir_list_free(r->names, r->name_count);
  if (r->owner_ref) napi_delete_reference(env, r->owner_ref);
  if (r->work) napi_delete_async_work(env, r->work);
  free(r->buffer); free(r->name1); free(r->name2);
  free(r);
}

static napi_value queue_async(napi_env env, napi_value self, async_request *r, const char *label) {
  napi_value promise, resource;
  if (napi_create_promise(env, &r->deferred, &promise) != napi_ok ||
      (self && napi_create_reference(env, self, 1, &r->owner_ref) != napi_ok) ||
      napi_create_string_utf8(env, label, NAPI_AUTO_LENGTH, &resource) != napi_ok ||
      napi_create_async_work(env, NULL, resource, async_execute, async_complete, r, &r->work) != napi_ok) {
    if (r->owner_ref) napi_delete_reference(env, r->owner_ref);
    free(r->buffer); free(r->name1); free(r->name2); free(r);
    napi_throw_error(env, "NATIVE_ASYNC_SETUP_FAILED", "Unable to create asynchronous native work.");
    return NULL;
  }
  if (napi_queue_async_work(env, r->work) != napi_ok) {
    if (r->owner_ref) napi_delete_reference(env, r->owner_ref);
    napi_delete_async_work(env, r->work);
    free(r->buffer); free(r->name1); free(r->name2); free(r);
    napi_throw_error(env, "NATIVE_ASYNC_QUEUE_FAILED", "Unable to queue asynchronous native work.");
    return NULL;
  }
  return promise;
}

static napi_value file_write_async(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  bool is_buffer = false;
  if (argc == 1) napi_is_buffer(env, argv[0], &is_buffer);
  if (!file || argc != 1 || !is_buffer) {
    napi_throw_type_error(env, "ERR_ARGUMENTS", "writeAsync requires a Buffer."); return NULL;
  }
  void *source = NULL; size_t length = 0;
  napi_get_buffer_info(env, argv[0], &source, &length);
  async_request *r = calloc(1, sizeof(*r));
  if (!r) return throw_errno(env, ENOMEM, "writeAsync");
  r->buffer = malloc(length ? length : 1);
  if (!r->buffer) { free(r); return throw_errno(env, ENOMEM, "writeAsync"); }
  if (length) memcpy(r->buffer, source, length);
  r->kind = ASYNC_WRITE; r->file = file; r->length = length;
  return queue_async(env, self, r, "native file write");
}

static napi_value file_read_async(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  uint32_t capacity = 0;
  if (!file || argc != 1 || napi_get_value_uint32(env, argv[0], &capacity) != napi_ok || capacity > 16 * 1024 * 1024) {
    napi_throw_range_error(env, "ERR_READ_LIMIT", "readAsync requires a maximum between 0 and 16 MiB."); return NULL;
  }
  async_request *r = calloc(1, sizeof(*r));
  if (!r) return throw_errno(env, ENOMEM, "readAsync");
  r->buffer = malloc(capacity ? capacity : 1);
  if (!r->buffer) { free(r); return throw_errno(env, ENOMEM, "readAsync"); }
  r->kind = ASYNC_READ; r->file = file; r->length = capacity;
  return queue_async(env, self, r, "native file read");
}

static napi_value file_read_at_async(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2], self;
  napi_get_cb_info(env, info, &argc, argv, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  double offset_number = -1; uint32_t capacity = 0;
  if (!file || argc != 2 || napi_get_value_double(env, argv[0], &offset_number) != napi_ok ||
      !isfinite(offset_number) || offset_number < 0 || offset_number > 9007199254740991.0 ||
      offset_number != (double)(uint64_t)offset_number ||
      napi_get_value_uint32(env, argv[1], &capacity) != napi_ok || capacity > 16 * 1024 * 1024) {
    napi_throw_range_error(env, "ERR_READ_LIMIT", "readAtAsync requires a safe non-negative integer offset and a maximum between 0 and 16 MiB.");
    return NULL;
  }
  off_t offset = (off_t)offset_number;
  if ((double)offset != offset_number) { napi_throw_range_error(env, "ERR_READ_OFFSET", "readAtAsync offset is outside the platform range."); return NULL; }
  async_request *r = calloc(1, sizeof(*r));
  if (!r) return throw_errno(env, ENOMEM, "readAtAsync");
  r->buffer = malloc(capacity ? capacity : 1);
  if (!r->buffer) { free(r); return throw_errno(env, ENOMEM, "readAtAsync"); }
  r->kind = ASYNC_READ_AT; r->file = file; r->length = capacity; r->offset = offset;
  return queue_async(env, self, r, "native file positional read");
}

static napi_value file_sync_async(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_file *file = NULL; napi_unwrap(env, self, (void **)&file);
  if (!file) { napi_throw_type_error(env, "ERR_NATIVE_HANDLE", "Invalid file capability."); return NULL; }
  async_request *r = calloc(1, sizeof(*r));
  if (!r) return throw_errno(env, ENOMEM, "syncAsync");
  r->kind = ASYNC_FILE_SYNC; r->file = file;
  return queue_async(env, self, r, "native file sync");
}

static napi_value dir_sync_async(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  re_dir *dir = NULL; napi_unwrap(env, self, (void **)&dir);
  if (!dir) { napi_throw_type_error(env, "ERR_NATIVE_HANDLE", "Invalid directory capability."); return NULL; }
  async_request *r = calloc(1, sizeof(*r));
  if (!r) return throw_errno(env, ENOMEM, "syncAsync");
  r->kind = ASYNC_DIR_SYNC; r->dir = dir;
  return queue_async(env, self, r, "native directory sync");
}


static int async_copy_name(napi_env env, napi_value value, char **out) {
  return get_string(env, value, out);
}
static napi_value dir_open_child_async(napi_env env, napi_callback_info info) {
  size_t argc=1; napi_value argv[1], self; napi_get_cb_info(env,info,&argc,argv,&self,NULL);
  re_dir *dir=NULL; napi_unwrap(env,self,(void **)&dir);
  if(!dir||argc!=1){napi_throw_type_error(env,"ERR_ARGUMENTS","openChildAsync requires a child name.");return NULL;}
  async_request *r=calloc(1,sizeof(*r)); if(!r)return throw_errno(env,ENOMEM,"openChildAsync");
  int rc=async_copy_name(env,argv[0],&r->name1); if(rc){free(r);return throw_errno(env,rc,"openChildAsync");}
  r->kind=ASYNC_DIR_OPEN_CHILD;r->dir=dir;return queue_async(env,self,r,"native directory open child");
}
static napi_value dir_mkdir_async(napi_env env, napi_callback_info info) {
  size_t argc=2; napi_value argv[2],self; napi_get_cb_info(env,info,&argc,argv,&self,NULL);
  re_dir *dir=NULL;napi_unwrap(env,self,(void **)&dir);
  if(!dir||argc<1){napi_throw_type_error(env,"ERR_ARGUMENTS","mkdirAsync requires a child name.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"mkdirAsync");
  int rc=async_copy_name(env,argv[0],&r->name1);if(rc){free(r);return throw_errno(env,rc,"mkdirAsync");}
  uint32_t mode=0700;if(argc>1&&napi_get_value_uint32(env,argv[1],&mode)!=napi_ok){free(r->name1);free(r);napi_throw_type_error(env,"ERR_ARGUMENTS","Invalid mkdir mode.");return NULL;}
  r->kind=ASYNC_DIR_MKDIR;r->dir=dir;r->mode=(mode_t)mode;return queue_async(env,self,r,"native directory mkdir");
}
static napi_value dir_create_async(napi_env env, napi_callback_info info) {
  size_t argc=2;napi_value argv[2],self;napi_get_cb_info(env,info,&argc,argv,&self,NULL);
  re_dir*dir=NULL;napi_unwrap(env,self,(void**)&dir);
  if(!dir||argc<1){napi_throw_type_error(env,"ERR_ARGUMENTS","createExclusiveAsync requires a child name.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"createExclusiveAsync");
  int rc=async_copy_name(env,argv[0],&r->name1);if(rc){free(r);return throw_errno(env,rc,"createExclusiveAsync");}
  uint32_t mode=0600;if(argc>1&&napi_get_value_uint32(env,argv[1],&mode)!=napi_ok){free(r->name1);free(r);napi_throw_type_error(env,"ERR_ARGUMENTS","Invalid create mode.");return NULL;}
  r->kind=ASYNC_DIR_CREATE;r->dir=dir;r->mode=(mode_t)mode;return queue_async(env,self,r,"native directory create");
}
static napi_value dir_open_read_async(napi_env env, napi_callback_info info) {
  size_t argc=1;napi_value argv[1],self;napi_get_cb_info(env,info,&argc,argv,&self,NULL);
  re_dir*dir=NULL;napi_unwrap(env,self,(void**)&dir);
  if(!dir||argc!=1){napi_throw_type_error(env,"ERR_ARGUMENTS","openReadAsync requires a child name.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"openReadAsync");
  int rc=async_copy_name(env,argv[0],&r->name1);if(rc){free(r);return throw_errno(env,rc,"openReadAsync");}
  r->kind=ASYNC_DIR_OPEN_READ;r->dir=dir;return queue_async(env,self,r,"native directory open read");
}
static napi_value dir_publish_async(napi_env env, napi_callback_info info) {
  size_t argc=3;napi_value argv[3],self;napi_get_cb_info(env,info,&argc,argv,&self,NULL);
  re_dir*dir=NULL;napi_unwrap(env,self,(void**)&dir);
  if(!dir||argc<2){napi_throw_type_error(env,"ERR_ARGUMENTS","publishAsync requires staged and target names.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"publishAsync");
  int rc=async_copy_name(env,argv[0],&r->name1);if(!rc)rc=async_copy_name(env,argv[1],&r->name2);
  if(rc){free(r->name1);free(r->name2);free(r);return throw_errno(env,rc,"publishAsync");}
  bool no_replace=false;if(argc>2&&napi_get_value_bool(env,argv[2],&no_replace)!=napi_ok){free(r->name1);free(r->name2);free(r);napi_throw_type_error(env,"ERR_ARGUMENTS","Invalid publish no-replace flag.");return NULL;}
  r->kind=ASYNC_DIR_PUBLISH;r->dir=dir;r->flag=no_replace?1:0;return queue_async(env,self,r,"native directory publish");
}
static napi_value dir_unlink_async(napi_env env, napi_callback_info info) {
  size_t argc=1;napi_value argv[1],self;napi_get_cb_info(env,info,&argc,argv,&self,NULL);
  re_dir*dir=NULL;napi_unwrap(env,self,(void**)&dir);
  if(!dir||argc!=1){napi_throw_type_error(env,"ERR_ARGUMENTS","unlinkAsync requires a child name.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"unlinkAsync");
  int rc=async_copy_name(env,argv[0],&r->name1);if(rc){free(r);return throw_errno(env,rc,"unlinkAsync");}
  r->kind=ASYNC_DIR_UNLINK;r->dir=dir;return queue_async(env,self,r,"native directory unlink");
}
static napi_value dir_rmdir_async(napi_env env, napi_callback_info info) {
  size_t argc=1; napi_value argv[1],self; napi_get_cb_info(env,info,&argc,argv,&self,NULL);
  re_dir*dir=NULL;napi_unwrap(env,self,(void**)&dir);
  if(!dir||argc!=1){napi_throw_type_error(env,"ERR_ARGUMENTS","rmdirAsync requires a child name.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"rmdirAsync");
  int rc=async_copy_name(env,argv[0],&r->name1);if(rc){free(r);return throw_errno(env,rc,"rmdirAsync");}
  r->kind=ASYNC_DIR_RMDIR;r->dir=dir;return queue_async(env,self,r,"native directory rmdir");
}

static napi_value dir_list_async(napi_env env, napi_callback_info info) {
  napi_value self;napi_get_cb_info(env,info,NULL,NULL,&self,NULL);
  re_dir*dir=NULL;napi_unwrap(env,self,(void**)&dir);
  if(!dir){napi_throw_type_error(env,"ERR_NATIVE_HANDLE","Invalid directory capability.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"listAsync");
  r->kind=ASYNC_DIR_LIST;r->dir=dir;return queue_async(env,self,r,"native directory list");
}
static napi_value file_close_async(napi_env env, napi_callback_info info) {
  napi_value self;napi_get_cb_info(env,info,NULL,NULL,&self,NULL);
  re_file*file=NULL;napi_unwrap(env,self,(void**)&file);
  if(!file){napi_throw_type_error(env,"ERR_NATIVE_HANDLE","Invalid file capability.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"closeAsync");
  r->kind=ASYNC_FILE_CLOSE;r->file=file;return queue_async(env,self,r,"native file close");
}
static napi_value dir_close_async(napi_env env, napi_callback_info info) {
  napi_value self;napi_get_cb_info(env,info,NULL,NULL,&self,NULL);
  re_dir*dir=NULL;napi_unwrap(env,self,(void**)&dir);
  if(!dir){napi_throw_type_error(env,"ERR_NATIVE_HANDLE","Invalid directory capability.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"closeAsync");
  r->kind=ASYNC_DIR_CLOSE;r->dir=dir;return queue_async(env,self,r,"native directory close");
}
static napi_value open_trusted_async(napi_env env, napi_callback_info info) {
  size_t argc=1;napi_value argv[1];napi_get_cb_info(env,info,&argc,argv,NULL,NULL);
  if(argc!=1){napi_throw_type_error(env,"ERR_ARGUMENTS","openTrustedAsync requires one absolute path.");return NULL;}
  async_request*r=calloc(1,sizeof(*r));if(!r)return throw_errno(env,ENOMEM,"openTrustedAsync");
  int rc=async_copy_name(env,argv[0],&r->name1);if(rc){free(r);return throw_errno(env,rc,"openTrustedAsync");}
  r->kind=ASYNC_OPEN_TRUSTED;return queue_async(env,NULL,r,"native open trusted directory");
}

static void finalize_addon_state(napi_env env, void *data, void *hint) {
  (void)hint;
  addon_state *state = data;
  if (!state) return;
  if (state->dir_constructor) napi_delete_reference(env, state->dir_constructor);
  if (state->file_constructor) napi_delete_reference(env, state->file_constructor);
  free(state);
}

static napi_value init(napi_env env, napi_value exports) {
  addon_state *state = calloc(1, sizeof(*state));
  if (!state) { napi_throw_error(env, "ENOMEM", "Unable to allocate addon state."); return NULL; }
  napi_property_descriptor dir_methods[] = {
    {"assertPrivate", 0, dir_assert_private, 0, 0, 0, napi_default, 0},
    {"getMountIdentity", 0, dir_get_mount_identity_v4, 0, 0, 0, napi_default, 0},
    {"getDirectoryIdentity", 0, dir_get_directory_identity_v5, 0, 0, 0, napi_default, 0},
    {"lockExclusive", 0, dir_lock_exclusive, 0, 0, 0, napi_default, 0},
    {"assertLocked", 0, dir_assert_locked, 0, 0, 0, napi_default, 0},
    {"unlock", 0, dir_unlock, 0, 0, 0, napi_default, 0},
    {"assertIdentity", 0, dir_assert_identity, 0, 0, 0, napi_default, 0},
    {"assertChildIdentity", 0, dir_assert_child_identity, 0, 0, 0, napi_default, 0},
    {"assertChildArchiveIdentity", 0, dir_assert_child_archive_identity, 0, 0, 0, napi_default, 0},
    {"assertArchiveEntryIdentity", 0, dir_assert_archive_entry_identity, 0, 0, 0, napi_default, 0},
    {"listEntries", 0, dir_list_entries, 0, 0, 0, napi_default, 0},
    {"openChild", 0, dir_open_child, 0, 0, 0, napi_default, 0},
    {"openChildArchive", 0, dir_open_child_archive, 0, 0, 0, napi_default, 0},
    {"openReadArchive", 0, dir_open_read_archive, 0, 0, 0, napi_default, 0},
    {"openChildAsync", 0, dir_open_child_async, 0, 0, 0, napi_default, 0},
    {"mkdir", 0, dir_mkdir, 0, 0, 0, napi_default, 0},
    {"mkdirAsync", 0, dir_mkdir_async, 0, 0, 0, napi_default, 0},
    {"createExclusive", 0, dir_create_exclusive, 0, 0, 0, napi_default, 0},
    {"createExclusiveAsync", 0, dir_create_async, 0, 0, 0, napi_default, 0},
    {"openRead", 0, dir_open_read, 0, 0, 0, napi_default, 0},
    {"openLock", 0, dir_open_lock, 0, 0, 0, napi_default, 0},
    {"openReadAsync", 0, dir_open_read_async, 0, 0, 0, napi_default, 0},
    {"assertEntryIdentity", 0, dir_assert_entry_identity, 0, 0, 0, napi_default, 0},
    {"publish", 0, dir_publish, 0, 0, 0, napi_default, 0},
    {"publishBetween", 0, dir_publish_between, 0, 0, 0, napi_default, 0},
    {"publishFileBetween", 0, dir_publish_file_between, 0, 0, 0, napi_default, 0},
    {"publishAsync", 0, dir_publish_async, 0, 0, 0, napi_default, 0},
    {"unlink", 0, dir_unlink, 0, 0, 0, napi_default, 0},
    {"rmdir", 0, dir_rmdir, 0, 0, 0, napi_default, 0},
    {"unlinkPinned", 0, dir_unlink_pinned, 0, 0, 0, napi_default, 0},
    {"rmdirPinned", 0, dir_rmdir_pinned, 0, 0, 0, napi_default, 0},
    {"movePinnedToTombstone", 0, dir_move_pinned_to_tombstone, 0, 0, 0, napi_default, 0},
    {"moveDirectoryToTombstone", 0, dir_move_directory_to_tombstone, 0, 0, 0, napi_default, 0},
    {"unlinkPinnedTombstone", 0, dir_unlink_pinned_tombstone, 0, 0, 0, napi_default, 0},
    {"rmdirPinnedTombstone", 0, dir_rmdir_pinned_tombstone, 0, 0, 0, napi_default, 0},
    {"unlinkAsync", 0, dir_unlink_async, 0, 0, 0, napi_default, 0},
    {"rmdirAsync", 0, dir_rmdir_async, 0, 0, 0, napi_default, 0},
    {"list", 0, dir_list, 0, 0, 0, napi_default, 0},
    {"listAsync", 0, dir_list_async, 0, 0, 0, napi_default, 0},
    {"sync", 0, dir_sync, 0, 0, 0, napi_default, 0},
    {"syncAsync", 0, dir_sync_async, 0, 0, 0, napi_default, 0},
    {"close", 0, dir_close, 0, 0, 0, napi_default, 0},
    {"closeAsync", 0, dir_close_async, 0, 0, 0, napi_default, 0}
  };
  napi_property_descriptor file_methods[] = {
    {"write", 0, file_write, 0, 0, 0, napi_default, 0},
    {"writeAsync", 0, file_write_async, 0, 0, 0, napi_default, 0},
    {"read", 0, file_read, 0, 0, 0, napi_default, 0},
    {"readAsync", 0, file_read_async, 0, 0, 0, napi_default, 0},
    {"readAtAsync", 0, file_read_at_async, 0, 0, 0, napi_default, 0},
    {"assertUnchanged", 0, file_assert_unchanged, 0, 0, 0, napi_default, 0},
    {"assertIdentity", 0, file_assert_identity, 0, 0, 0, napi_default, 0},
    {"sync", 0, file_sync, 0, 0, 0, napi_default, 0},
    {"syncAsync", 0, file_sync_async, 0, 0, 0, napi_default, 0},
    {"close", 0, file_close, 0, 0, 0, napi_default, 0},
    {"closeAsync", 0, file_close_async, 0, 0, 0, napi_default, 0}
  };
  napi_value dir_ctor_value, file_ctor_value;
  if (napi_define_class(env, "NativeDirectoryCapability", NAPI_AUTO_LENGTH, dir_ctor, NULL,
                        sizeof(dir_methods)/sizeof(dir_methods[0]), dir_methods, &dir_ctor_value) != napi_ok ||
      napi_create_reference(env, dir_ctor_value, 1, &state->dir_constructor) != napi_ok ||
      napi_define_class(env, "NativeFileCapability", NAPI_AUTO_LENGTH, file_ctor, NULL,
                        sizeof(file_methods)/sizeof(file_methods[0]), file_methods, &file_ctor_value) != napi_ok ||
      napi_create_reference(env, file_ctor_value, 1, &state->file_constructor) != napi_ok) {
    finalize_addon_state(env, state, NULL);
    napi_throw_error(env, "NATIVE_INIT_FAILED", "Unable to initialize native capability classes.");
    return NULL;
  }
  if (napi_set_instance_data(env, state, finalize_addon_state, NULL) != napi_ok) {
    finalize_addon_state(env, state, NULL);
    napi_throw_error(env, "NATIVE_INIT_FAILED", "Unable to register per-environment addon state.");
    return NULL;
  }
  napi_property_descriptor functions[] = {
    {"openTrusted", 0, open_trusted, 0, 0, 0, napi_default, 0},
    {"openTrustedAsync", 0, open_trusted_async, 0, 0, 0, napi_default, 0}
  };
  napi_define_properties(env, exports, sizeof(functions)/sizeof(functions[0]), functions);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
