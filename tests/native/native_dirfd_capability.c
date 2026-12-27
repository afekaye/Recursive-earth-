#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <dirent.h>
#include <fcntl.h>
#include <sys/file.h>
#include <limits.h>
#include <linux/openat2.h>
#include <linux/fs.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/random.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <time.h>
#ifdef RE_DIRFD_DIAGNOSTICS
#include <stdio.h>
#endif

#ifndef SYS_openat2
#error "Linux openat2 is required; no pathname fallback is permitted"
#endif
#ifndef SYS_renameat2
#error "Linux renameat2 is required; no pathname fallback is permitted"
#endif

#ifdef RE_NATIVE_TEST_FAILPOINTS
static void native_test_failpoint(const char *name) {
  const char *configured = getenv("RE_NATIVE_FAILPOINT");
  if (configured && strcmp(configured, name) == 0) _exit(86);
}
#else
#define native_test_failpoint(name) ((void)0)
#endif

enum cap_state { CAP_OPEN = 1, CAP_CLOSING = 2, CAP_CLOSED = 3 };

struct re_dir {
  pthread_mutex_t mutex;
  pthread_cond_t changed;
  enum cap_state state;
  unsigned active;
  int fd;
  int lock_fd;
#ifdef RE_TESTING
  int test_unlock_error;
  int test_swap_pinned_tombstone_after_rename;
  int test_swap_pinned_source_before_move;
#endif
  int close_error;
};

struct re_file {
  pthread_mutex_t mutex;
  pthread_cond_t changed;
  enum cap_state state;
  unsigned active;
  int fd;
  int close_error;
  struct stat opened_stat;
  int has_opened_stat;
};

static int openat2_call(int dirfd, const char *name, int flags, mode_t mode) {
  struct open_how how = {
    .flags = (uint64_t)flags,
    .mode = (uint64_t)mode,
    .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS
  };
  int fd = (int)syscall(SYS_openat2, dirfd, name, &how, sizeof(how));
  if (fd < 0 && (errno == ENOSYS || errno == EPERM || errno == EINVAL)) {
#ifdef RE_DIRFD_DIAGNOSTICS
    fprintf(stderr, "re_openat2_unsupported: component=%s raw_errno=%d flags=0x%x resolve=0x%llx\n", name, errno, flags, (unsigned long long)how.resolve);
#endif
    errno = ENOTSUP;
  }
  return fd;
}

static int valid_utf8(const unsigned char *s) {
  size_t length = strnlen((const char *)s, NAME_MAX + 1);
  size_t index = 0;
  while (index < length) {
    unsigned char lead = s[index];
    if (lead <= 0x7f) { index++; continue; }
    if (lead >= 0xc2 && lead <= 0xdf) {
      if (index + 1 >= length || (s[index + 1] & 0xc0) != 0x80) return 0;
      index += 2; continue;
    }
    if (lead >= 0xe0 && lead <= 0xef) {
      if (index + 2 >= length) return 0;
      unsigned char b1 = s[index + 1], b2 = s[index + 2];
      if ((b1 & 0xc0) != 0x80 || (b2 & 0xc0) != 0x80 ||
          (lead == 0xe0 && b1 < 0xa0) || (lead == 0xed && b1 >= 0xa0)) return 0;
      index += 3; continue;
    }
    if (lead >= 0xf0 && lead <= 0xf4) {
      if (index + 3 >= length) return 0;
      unsigned char b1 = s[index + 1], b2 = s[index + 2], b3 = s[index + 3];
      if ((b1 & 0xc0) != 0x80 || (b2 & 0xc0) != 0x80 || (b3 & 0xc0) != 0x80 ||
          (lead == 0xf0 && b1 < 0x90) || (lead == 0xf4 && b1 >= 0x90)) return 0;
      index += 4; continue;
    }
    return 0;
  }
  return 1;
}
static int valid_name(const char *name) {
  if (!name || !name[0] || strnlen(name, 181) > 180 || strcmp(name, ".") == 0 || strcmp(name, "..") == 0) return 0;
  for (const unsigned char *p = (const unsigned char *)name; *p; ++p) {
    if (!( (*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') ||
           (*p >= '0' && *p <= '9') || *p == '.' || *p == '_' || *p == '-' )) return 0;
  }
  return 1;
}

static int archive_component_error(const unsigned char *s) {
  if (!s) return EINVAL;
  size_t length = strnlen((const char *)s, NAME_MAX + 1);
  if (length == 0 || length > NAME_MAX) return EINVAL;
  if (!valid_utf8(s)) return EILSEQ;
  size_t i = 0;
  while (i < length) {
    uint32_t cp;
    unsigned char lead = s[i++];
    if (lead <= 0x7f) cp = lead;
    else if (lead <= 0xdf) { cp = (uint32_t)(lead & 0x1f) << 6; cp |= (uint32_t)(s[i++] & 0x3f); }
    else if (lead <= 0xef) { cp = (uint32_t)(lead & 0x0f) << 12; cp |= (uint32_t)(s[i++] & 0x3f) << 6; cp |= (uint32_t)(s[i++] & 0x3f); }
    else { cp = (uint32_t)(lead & 0x07) << 18; cp |= (uint32_t)(s[i++] & 0x3f) << 12; cp |= (uint32_t)(s[i++] & 0x3f) << 6; cp |= (uint32_t)(s[i++] & 0x3f); }
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp == '/' || cp == '\\' || cp == ':') return EINVAL;
  }
  if ((length == 1 && s[0] == '.') || (length == 2 && s[0] == '.' && s[1] == '.')) return EINVAL;
  return 0;
}

static int trusted_mode(const struct stat *st, uid_t euid) {
  mode_t mode = st->st_mode & 07777;
  if (!S_ISDIR(st->st_mode) || (st->st_uid != 0 && st->st_uid != euid)) return 0;
  if ((mode & 0022) && !(st->st_uid == 0 && (mode & S_ISVTX))) return 0;
  return 1;
}

static int dir_acquire(re_dir *dir, int *fd) {
  if (!dir || !fd) return EINVAL;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  if (dir->state != CAP_OPEN || dir->fd < 0) rc = EBADF;
  else { dir->active++; *fd = dir->fd; }
  pthread_mutex_unlock(&dir->mutex);
  return rc;
}

static void dir_release(re_dir *dir) {
  pthread_mutex_lock(&dir->mutex);
  if (dir->active) dir->active--;
  if (!dir->active) pthread_cond_broadcast(&dir->changed);
  pthread_mutex_unlock(&dir->mutex);
}

int re_dir_lock_exclusive(re_dir *dir) {
  if (!dir) return EINVAL;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  if (dir->state != CAP_OPEN || dir->fd < 0) rc = EBADF;
  else if (dir->lock_fd >= 0) rc = EBUSY;
  else {
    int lock_fd = openat2_call(dir->fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
    if (lock_fd < 0) rc = errno;
    else if (flock(lock_fd, LOCK_EX | LOCK_NB) != 0) {
      rc = (errno == EWOULDBLOCK || errno == EAGAIN) ? EBUSY : errno;
      close(lock_fd);
    } else dir->lock_fd = lock_fd;
  }
  pthread_mutex_unlock(&dir->mutex);
  return rc;
}

int re_dir_assert_locked(re_dir *dir) {
  if (!dir) return EINVAL;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  if (dir->state != CAP_OPEN || dir->fd < 0) rc = EBADF;
  else if (dir->lock_fd < 0) rc = ENOLCK;
  else {
    struct stat directory_stat, lock_stat;
    if (fstat(dir->fd, &directory_stat) != 0 || fstat(dir->lock_fd, &lock_stat) != 0) rc = errno;
    else if (directory_stat.st_dev != lock_stat.st_dev || directory_stat.st_ino != lock_stat.st_ino) rc = ESTALE;
  }
  pthread_mutex_unlock(&dir->mutex);
  return rc;
}

int re_dir_unlock(re_dir *dir) {
  if (!dir) return EINVAL;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  if (dir->lock_fd < 0) {
    pthread_mutex_unlock(&dir->mutex);
    return ENOLCK;
  }
  int lock_fd = dir->lock_fd;
#ifdef RE_TESTING
  if (dir->test_unlock_error != 0) {
    rc = dir->test_unlock_error;
    dir->test_unlock_error = 0;
    pthread_mutex_unlock(&dir->mutex);
    return rc;
  }
#endif
  if (flock(lock_fd, LOCK_UN) != 0) {
    rc = errno;
    pthread_mutex_unlock(&dir->mutex);
    return rc;
  }
  dir->lock_fd = -1;
  pthread_mutex_unlock(&dir->mutex);
  if (close(lock_fd) != 0) return errno;
  return 0;
}

#ifdef RE_TESTING
int re_dir_test_fail_next_unlock(re_dir *dir, int error_code) {
  if (!dir || error_code <= 0) return EINVAL;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  if (dir->state != CAP_OPEN || dir->fd < 0) rc = EBADF;
  else if (dir->lock_fd < 0) rc = ENOLCK;
  else dir->test_unlock_error = error_code;
  pthread_mutex_unlock(&dir->mutex);
  return rc;
}
#endif

#ifdef RE_TESTING
int re_dir_test_swap_pinned_tombstone_after_rename(re_dir *dir) {
  if (!dir) return EINVAL;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  if (dir->state != CAP_OPEN || dir->fd < 0) rc = EBADF;
  else if (dir->test_swap_pinned_tombstone_after_rename) rc = EBUSY;
  else dir->test_swap_pinned_tombstone_after_rename = 1;
  pthread_mutex_unlock(&dir->mutex);
  return rc;
}
int re_dir_test_swap_pinned_source_before_move(re_dir *dir) {
  if (!dir) return EINVAL;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  if (dir->state != CAP_OPEN || dir->fd < 0) rc = EBADF;
  else if (dir->test_swap_pinned_source_before_move) rc = EBUSY;
  else dir->test_swap_pinned_source_before_move = 1;
  pthread_mutex_unlock(&dir->mutex);
  return rc;
}
static int test_swap_source_before_move(re_dir *dir, int parent_fd, const char *name) {
  int armed = 0;
  int rc = pthread_mutex_lock(&dir->mutex);
  if (rc) return rc;
  armed = dir->test_swap_pinned_source_before_move;
  dir->test_swap_pinned_source_before_move = 0;
  pthread_mutex_unlock(&dir->mutex);
  if (!armed) return 0;
  const char saved_name[] = ".re-pinned-source-displaced";
  if (syscall(SYS_renameat2, parent_fd, name, parent_fd, saved_name, RENAME_NOREPLACE) != 0) return errno;
  int fd = openat(parent_fd, name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (fd < 0) return errno;
  const char replacement[] = "replacement-before-rename";
  size_t offset = 0;
  while (offset < sizeof(replacement) - 1) {
    ssize_t count = write(fd, replacement + offset, sizeof(replacement) - 1 - offset);
    if (count < 0) { if (errno == EINTR) continue; rc = errno; break; }
    if (count == 0) { rc = EIO; break; }
    offset += (size_t)count;
  }
  if (!rc && fsync(fd) != 0) rc = errno;
  if (close(fd) != 0 && !rc) rc = errno;
  if (!rc && fsync(parent_fd) != 0) rc = errno;
  return rc;
}
#endif

int re_dir_assert_private(re_dir *dir) {
  int fd = -1;
  int rc = dir_acquire(dir, &fd);
  if (rc) return rc;
  struct stat st;
  if (fstat(fd, &st) < 0) rc = errno;
  else if (!S_ISDIR(st.st_mode) || st.st_uid != geteuid() || (st.st_mode & 0077) != 0) rc = EPERM;
  dir_release(dir);
  return rc;
}

static int file_acquire(re_file *file, int *fd) {
  if (!file || !fd) return EINVAL;
  int rc = pthread_mutex_lock(&file->mutex);
  if (rc) return rc;
  if (file->state != CAP_OPEN || file->fd < 0) rc = EBADF;
  else { file->active++; *fd = file->fd; }
  pthread_mutex_unlock(&file->mutex);
  return rc;
}

static void file_release(re_file *file) {
  pthread_mutex_lock(&file->mutex);
  if (file->active) file->active--;
  if (!file->active) pthread_cond_broadcast(&file->changed);
  pthread_mutex_unlock(&file->mutex);
}

static int dir_wrap(int fd, re_dir **out) {
  re_dir *dir = calloc(1, sizeof(*dir));
  if (!dir) { close(fd); return ENOMEM; }
  int rc = pthread_mutex_init(&dir->mutex, NULL);
  if (rc) { close(fd); free(dir); return rc; }
  rc = pthread_cond_init(&dir->changed, NULL);
  if (rc) { pthread_mutex_destroy(&dir->mutex); close(fd); free(dir); return rc; }
  dir->state = CAP_OPEN;
  dir->fd = fd;
  dir->lock_fd = -1;
  *out = dir;
  return 0;
}

static int file_wrap(int fd, re_file **out) {
  re_file *file = calloc(1, sizeof(*file));
  if (!file) { close(fd); return ENOMEM; }
  int rc = pthread_mutex_init(&file->mutex, NULL);
  if (rc) { close(fd); free(file); return rc; }
  rc = pthread_cond_init(&file->changed, NULL);
  if (rc) { pthread_mutex_destroy(&file->mutex); close(fd); free(file); return rc; }
  file->state = CAP_OPEN;
  file->fd = fd;
  *out = file;
  return 0;
}

int re_dir_open_trusted(const char *absolute_path, re_dir **out) {
  if (!absolute_path || !out || absolute_path[0] != '/') return EINVAL;
  *out = NULL;
  size_t length = strlen(absolute_path);
  if (length < 2 || absolute_path[length - 1] == '/') return EINVAL;
  int current = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (current < 0) return errno;
  const char *cursor = absolute_path + 1;
  uid_t euid = geteuid();

  while (*cursor) {
    const char *slash = strchr(cursor, '/');
    size_t component_length = slash ? (size_t)(slash - cursor) : strlen(cursor);
    if (!component_length || component_length > 180) { close(current); return EINVAL; }
    char component[181];
    memcpy(component, cursor, component_length);
    component[component_length] = '\0';
    if (!valid_name(component)) { close(current); return EINVAL; }

    struct stat parent_stat;
    if (fstat(current, &parent_stat) != 0) { int e = errno; close(current); return e; }
    if (!trusted_mode(&parent_stat, euid)) { close(current); return EPERM; }

    int next = openat2_call(current, component, O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
    if (next < 0) { int e = errno; close(current); return e; }
    struct stat child_stat;
    if (fstat(next, &child_stat) != 0) { int e = errno; close(next); close(current); return e; }
    if (!trusted_mode(&child_stat, euid)) { close(next); close(current); return EPERM; }
    close(current);
    current = next;
    if (!slash) break;
    cursor = slash + 1;
    if (!*cursor) { close(current); return EINVAL; }
  }
  return dir_wrap(current, out);
}

int re_dir_open_child(re_dir *parent, const char *name, re_dir **out) {
  if (!valid_name(name) || !out) return EINVAL;
  *out = NULL;
  int parent_fd, rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  int fd = openat2_call(parent_fd, name, O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
  rc = fd < 0 ? errno : dir_wrap(fd, out);
  dir_release(parent);
  return rc;
}
static int archive_identity_matches(const struct stat *st, const re_archive_entry_identity *expected) {
  return expected && (uint64_t)st->st_dev == expected->dev &&
    (uint64_t)st->st_ino == expected->ino && (int64_t)st->st_size == expected->size &&
    (uint32_t)st->st_mode == expected->mode &&
    (int64_t)st->st_mtim.tv_sec == expected->mtime_sec &&
    (uint32_t)st->st_mtim.tv_nsec == expected->mtime_nsec &&
    (int64_t)st->st_ctim.tv_sec == expected->ctime_sec &&
    (uint32_t)st->st_ctim.tv_nsec == expected->ctime_nsec;
}

int re_dir_open_child_archive(re_dir *parent, const char *name, const re_archive_entry_identity *expected, re_dir **out) {
  int name_error = archive_component_error((const unsigned char *)name);
  if (name_error || !expected || !out) return name_error ? name_error : EINVAL;
  *out = NULL;
  int parent_fd, rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  int fd = openat2_call(parent_fd, name, O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
  if (fd < 0) rc = (errno == ENOENT || errno == ENOTDIR || errno == ELOOP) ? ESTALE : errno;
  else {
    struct stat pinned, named;
    if (fstat(fd, &pinned) != 0) rc = errno;
    else if (!S_ISDIR(pinned.st_mode) || !archive_identity_matches(&pinned, expected)) rc = ESTALE;
    else if (fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = (errno == ENOENT) ? ESTALE : errno;
    else if (!S_ISDIR(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino ||
             !archive_identity_matches(&named, expected)) rc = ESTALE;
    if (rc) close(fd);
    else { rc = dir_wrap(fd, out); fd = -1; }
  }
  dir_release(parent);
  return rc;
}

int re_dir_open_read_archive(re_dir *parent, const char *name, const re_archive_entry_identity *expected, re_file **out) {
  int name_error = archive_component_error((const unsigned char *)name);
  if (name_error || !expected || !out) return name_error ? name_error : EINVAL;
  *out = NULL;
  int parent_fd, rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  int fd = openat2_call(parent_fd, name, O_RDONLY | O_CLOEXEC, 0);
  if (fd < 0) rc = (errno == ENOENT || errno == ELOOP) ? ESTALE : errno;
  else {
    struct stat pinned, named;
    if (fstat(fd, &pinned) != 0) rc = errno;
    else if (!S_ISREG(pinned.st_mode) || !archive_identity_matches(&pinned, expected)) rc = ESTALE;
    else if (fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = (errno == ENOENT) ? ESTALE : errno;
    else if (!S_ISREG(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino ||
             !archive_identity_matches(&named, expected)) rc = ESTALE;
    if (rc) close(fd);
    else {
      rc = file_wrap(fd, out);
      if (!rc) { (*out)->opened_stat = pinned; (*out)->has_opened_stat = 1; }
    }
  }
  dir_release(parent);
  return rc;
}

static int stat_matches_identity(const struct stat *st, const re_entry_identity *expected) {
  return expected && (uint64_t)st->st_dev == expected->dev &&
    (uint64_t)st->st_ino == expected->ino && (int64_t)st->st_size == expected->size &&
    (uint32_t)st->st_mode == expected->mode &&
    (int64_t)st->st_mtim.tv_sec == expected->mtime_sec &&
    (uint32_t)st->st_mtim.tv_nsec == expected->mtime_nsec &&
    (int64_t)st->st_ctim.tv_sec == expected->ctime_sec &&
    (uint32_t)st->st_ctim.tv_nsec == expected->ctime_nsec;
}
int re_dir_assert_child_identity(re_dir *parent, const char *name, re_dir *pinned_child) {
  if (!valid_name(name) || !pinned_child) return EINVAL;
  int parent_fd, child_fd;
  int rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  rc = dir_acquire(pinned_child, &child_fd);
  if (rc) { dir_release(parent); return rc; }
  struct stat pinned, named;
  if (fstat(child_fd, &pinned) != 0) rc = errno;
  else if (!S_ISDIR(pinned.st_mode)) rc = ENOTDIR;
  else if (fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = errno;
  else if (!S_ISDIR(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino) rc = ESTALE;
  dir_release(pinned_child);
  dir_release(parent);
  return rc;
}
int re_dir_assert_child_archive_identity(re_dir *parent, const char *name, re_dir *pinned_child) {
  int name_error = archive_component_error((const unsigned char *)name);
  if (name_error || !pinned_child) return name_error ? name_error : EINVAL;
  int parent_fd, child_fd;
  int rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  rc = dir_acquire(pinned_child, &child_fd);
  if (rc) { dir_release(parent); return rc; }
  struct stat pinned, named;
  if (fstat(child_fd, &pinned) != 0) rc = errno;
  else if (!S_ISDIR(pinned.st_mode)) rc = ENOTDIR;
  else if (fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = (errno == ENOENT) ? ESTALE : errno;
  else if (!S_ISDIR(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino) rc = ESTALE;
  dir_release(pinned_child);
  dir_release(parent);
  return rc;
}

int re_dir_assert_archive_file_identity(re_dir *dir, const char *name, re_file *identity_file) {
  int name_error = archive_component_error((const unsigned char *)name);
  if (name_error || !identity_file) return name_error ? name_error : EINVAL;
  int dirfd, filefd;
  int rc = dir_acquire(dir, &dirfd);
  if (rc) return rc;
  rc = file_acquire(identity_file, &filefd);
  if (rc) { dir_release(dir); return rc; }
  struct stat pinned, named;
  if (fstat(filefd, &pinned) != 0) rc = errno;
  else if (!S_ISREG(pinned.st_mode)) rc = EINVAL;
  else if (fstatat(dirfd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = (errno == ENOENT) ? ESTALE : errno;
  else if (!S_ISREG(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino) rc = ESTALE;
  file_release(identity_file);
  dir_release(dir);
  return rc;
}

int re_dir_assert_identity(re_dir *dir, const re_entry_identity *expected) {
  if (!expected) return EINVAL;
  int fd, rc = dir_acquire(dir, &fd);
  if (rc) return rc;
  struct stat current;
  if (fstat(fd, &current) != 0) rc = errno;
  else if (!S_ISDIR(current.st_mode) || !stat_matches_identity(&current, expected)) rc = ESTALE;
  dir_release(dir);
  return rc;
}
int re_file_assert_identity(re_file *file, const re_entry_identity *expected) {
  if (!expected) return EINVAL;
  int fd, rc = file_acquire(file, &fd);
  if (rc) return rc;
  struct stat current;
  if (fstat(fd, &current) != 0) rc = errno;
  else if (!S_ISREG(current.st_mode) || !stat_matches_identity(&current, expected)) rc = ESTALE;
  file_release(file);
  return rc;
}
int re_dir_list_entries(re_dir *dir, re_dir_entry **entries, size_t *count) {
  if (!entries || !count) return EINVAL;
  *entries = NULL; *count = 0;
  int dirfd, rc = dir_acquire(dir, &dirfd);
  if (rc) return rc;
  int scanfd = openat2_call(dirfd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
  if (scanfd < 0) { rc = errno; dir_release(dir); return rc; }
  DIR *stream = fdopendir(scanfd);
  if (!stream) { rc = errno; close(scanfd); dir_release(dir); return rc; }
  re_dir_entry *items = NULL;
  size_t used = 0, capacity = 0;
  errno = 0;
  struct dirent *entry;
  while ((entry = readdir(stream)) != NULL) {
    if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) { errno = 0; continue; }
    rc = archive_component_error((const unsigned char *)entry->d_name);
    if (rc) break;
    struct stat metadata;
    if (fstatat(dirfd, entry->d_name, &metadata, AT_SYMLINK_NOFOLLOW) != 0) {
      rc = (errno == ENOENT) ? ESTALE : errno;
      break;
    }
    if ((uint64_t)metadata.st_dev > 9007199254740991ULL ||
        (uint64_t)metadata.st_ino > 9007199254740991ULL ||
        metadata.st_size < 0 || (uint64_t)metadata.st_size > 9007199254740991ULL) {
      rc = EOVERFLOW;
      break;
    }
    if (used == capacity) {
      size_t next_capacity = capacity ? capacity * 2 : 16;
      if (next_capacity > 100000) { rc = EOVERFLOW; break; }
      re_dir_entry *next = realloc(items, next_capacity * sizeof(*items));
      if (!next) { rc = ENOMEM; break; }
      items = next; capacity = next_capacity;
    }
    items[used].name = strdup(entry->d_name);
    if (!items[used].name) { rc = ENOMEM; break; }
    items[used].metadata = metadata;
    used++;
    errno = 0;
  }
  if (!rc && errno) rc = errno;
  if (closedir(stream) != 0 && !rc) rc = errno;
  dir_release(dir);
  if (rc) { re_dir_entries_free(items, used); return rc; }
  *entries = items; *count = used;
  return 0;
}
void re_dir_entries_free(re_dir_entry *entries, size_t count) {
  if (!entries) return;
  for (size_t i = 0; i < count; ++i) free(entries[i].name);
  free(entries);
}


int re_dir_mkdir(re_dir *parent, const char *name, mode_t mode) {
  if (!valid_name(name)) return EINVAL;
  int fd, rc = dir_acquire(parent, &fd);
  if (rc) return rc;
  if (mkdirat(fd, name, mode & 0700) != 0) rc = errno;
  else {
    int child = openat2_call(fd, name, O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
    if (child < 0) {
      int primary_error = errno;
      /* Roll back the directory created by this call if post-create validation fails. */
      if (unlinkat(fd, name, AT_REMOVEDIR) != 0) rc = errno;
      else rc = primary_error;
    } else {
      struct stat st;
      if (fstat(child, &st) != 0) rc = errno;
      else if (!S_ISDIR(st.st_mode)) rc = ENOTDIR;
      close(child);
      if (rc) {
        int primary_error = rc;
        if (unlinkat(fd, name, AT_REMOVEDIR) != 0) rc = errno;
        else rc = primary_error;
      }
    }
  }
  dir_release(parent);
  return rc;
}

int re_dir_open_read(re_dir *parent, const char *name, re_file **out) {
  if (!valid_name(name) || !out) return EINVAL;
  *out = NULL;
  int dirfd, rc = dir_acquire(parent, &dirfd);
  if (rc) return rc;
  int fd = openat2_call(dirfd, name, O_RDONLY | O_CLOEXEC, 0);
  if (fd < 0) rc = errno;
  else {
    struct stat st;
    if (fstat(fd, &st) != 0) { rc = errno; close(fd); }
    else if (!S_ISREG(st.st_mode)) { rc = EINVAL; close(fd); }
    else {
      rc = file_wrap(fd, out);
      if (!rc) {
        (*out)->opened_stat = st;
        (*out)->has_opened_stat = 1;
      }
    }
  }
  dir_release(parent);
  return rc;
}

int re_dir_open_lock(re_dir *parent, const char *name, re_file **out) {
  if (!valid_name(name) || !out) return EINVAL;
  *out = NULL;
  int dirfd, rc = dir_acquire(parent, &dirfd);
  if (rc) return rc;
  int fd = openat2_call(dirfd, name, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (fd < 0) rc = errno;
  else {
    struct stat pinned, named;
    if (fstat(fd, &pinned) != 0) rc = errno;
    else if (!S_ISREG(pinned.st_mode) || pinned.st_uid != geteuid() ||
        (pinned.st_mode & 0077) != 0 || pinned.st_nlink != 1) rc = EPERM;
    else if (flock(fd, LOCK_EX | LOCK_NB) != 0) rc = (errno == EWOULDBLOCK || errno == EAGAIN) ? EBUSY : errno;
    else if (fstatat(dirfd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = errno;
    else if (!S_ISREG(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino) rc = ESTALE;
    if (rc) close(fd);
    else {
      rc = file_wrap(fd, out);
      if (!rc) { (*out)->opened_stat = pinned; (*out)->has_opened_stat = 1; }
    }
  }
  dir_release(parent);
  return rc;
}

int re_dir_create_exclusive(re_dir *parent, const char *name, mode_t mode, re_file **out) {
  if (!valid_name(name) || !out) return EINVAL;
  *out = NULL;
  int dirfd, rc = dir_acquire(parent, &dirfd);
  if (rc) return rc;
  int fd = openat2_call(dirfd, name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, mode & 0600);
  rc = fd < 0 ? errno : file_wrap(fd, out);
  dir_release(parent);
  return rc;
}

int re_file_read(re_file *file, void *buffer, size_t capacity, size_t *bytes_read) {
  if (!buffer || !bytes_read) return EINVAL;
  *bytes_read = 0;
  int fd, rc = file_acquire(file, &fd);
  if (rc) return rc;
  ssize_t n;
  do { n = read(fd, buffer, capacity); } while (n < 0 && errno == EINTR);
  if (n < 0) rc = errno; else *bytes_read = (size_t)n;
  file_release(file);
  return rc;
}

int re_file_read_at(re_file *file, off_t offset, void *buffer, size_t capacity, size_t *bytes_read) {
  if (offset < 0 || (!buffer && capacity) || !bytes_read) return EINVAL;
  *bytes_read = 0;
  int fd, rc = file_acquire(file, &fd);
  if (rc) return rc;
  ssize_t n;
  do { n = pread(fd, buffer, capacity, offset); } while (n < 0 && errno == EINTR);
  if (n < 0) rc = errno; else *bytes_read = (size_t)n;
  file_release(file);
  return rc;
}

int re_file_assert_unchanged(re_file *file) {
  if (!file) return EINVAL;
  int fd, rc = file_acquire(file, &fd);
  if (rc) return rc;
  struct stat current;
  if (!file->has_opened_stat) rc = EINVAL;
  else if (fstat(fd, &current) != 0) rc = errno;
  else if (!S_ISREG(current.st_mode) ||
      current.st_dev != file->opened_stat.st_dev ||
      current.st_ino != file->opened_stat.st_ino ||
      current.st_size != file->opened_stat.st_size ||
      current.st_mtim.tv_sec != file->opened_stat.st_mtim.tv_sec ||
      current.st_mtim.tv_nsec != file->opened_stat.st_mtim.tv_nsec ||
      current.st_ctim.tv_sec != file->opened_stat.st_ctim.tv_sec ||
      current.st_ctim.tv_nsec != file->opened_stat.st_ctim.tv_nsec) rc = ESTALE;
  file_release(file);
  return rc;
}

int re_dir_assert_file_identity(re_dir *dir, const char *name, re_file *identity_file) {
  int name_error = archive_component_error((const unsigned char *)name);
  if (name_error || !identity_file) return name_error ? name_error : EINVAL;
  int dirfd, filefd;
  int rc = dir_acquire(dir, &dirfd);
  if (rc) return rc;
  rc = file_acquire(identity_file, &filefd);
  if (rc) { dir_release(dir); return rc; }
  struct stat pinned, named;
  if (fstat(filefd, &pinned) != 0) rc = errno;
  else if (!S_ISREG(pinned.st_mode)) rc = EINVAL;
  else if (fstatat(dirfd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = errno;
  else if (!S_ISREG(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino) rc = ESTALE;
  file_release(identity_file);
  dir_release(dir);
  return rc;
}

int re_file_write(re_file *file, const void *buffer, size_t length, size_t *bytes_written) {
  if ((!buffer && length) || !bytes_written) return EINVAL;
  *bytes_written = 0;
  int fd, rc = file_acquire(file, &fd);
  if (rc) return rc;
  ssize_t n;
  do { n = write(fd, buffer, length); } while (n < 0 && errno == EINTR);
  if (n < 0) rc = errno; else *bytes_written = (size_t)n;
  file_release(file);
  return rc;
}

int re_file_sync(re_file *file) {
  int fd, rc = file_acquire(file, &fd);
  if (rc) return rc;
  int sync_rc;
  do { sync_rc = fsync(fd); } while (sync_rc != 0 && errno == EINTR);
  if (sync_rc != 0) rc = errno;
  file_release(file);
  return rc;
}

int re_file_close(re_file *file) {
  if (!file) return EINVAL;
  pthread_mutex_lock(&file->mutex);
  if (file->state == CAP_CLOSED) { int e = file->close_error; pthread_mutex_unlock(&file->mutex); return e; }
  if (file->state == CAP_CLOSING) {
    while (file->state != CAP_CLOSED) pthread_cond_wait(&file->changed, &file->mutex);
    int e = file->close_error; pthread_mutex_unlock(&file->mutex); return e;
  }
  file->state = CAP_CLOSING;
  while (file->active) pthread_cond_wait(&file->changed, &file->mutex);
  int fd = file->fd; file->fd = -1;
  pthread_mutex_unlock(&file->mutex);
  int close_rc = close(fd), close_error = close_rc == 0 ? 0 : errno;
  pthread_mutex_lock(&file->mutex);
  file->close_error = close_error; file->state = CAP_CLOSED;
  pthread_cond_broadcast(&file->changed);
  pthread_mutex_unlock(&file->mutex);
  return close_error;
}

int re_dir_publish(re_dir *dir, const char *staged, const char *target, int no_replace) {
  if (!valid_name(staged) || !valid_name(target)) return EINVAL;
  int fd, rc = dir_acquire(dir, &fd);
  if (rc) return rc;
  unsigned int flags = no_replace ? RENAME_NOREPLACE : 0;
  if (syscall(SYS_renameat2, fd, staged, fd, target, flags) != 0) {
    rc = errno;
    if (rc == ENOSYS || rc == EPERM || (no_replace && rc == EINVAL)) rc = ENOTSUP;
  }
  dir_release(dir);
  return rc;
}

int re_dir_publish_between(re_dir *source, const char *staged, re_dir *target_dir, const char *target, int no_replace) {
  if (!valid_name(staged) || !valid_name(target)) return EINVAL;
  if (!source || !target_dir) return EINVAL;
  int rc = re_dir_assert_private(source);
  if (rc) return rc;
  rc = re_dir_assert_private(target_dir);
  if (rc) return rc;

  int source_fd = -1, target_fd = -1;
  rc = dir_acquire(source, &source_fd);
  if (rc) return rc;
  rc = dir_acquire(target_dir, &target_fd);
  if (rc) { dir_release(source); return rc; }

  unsigned int flags = no_replace ? RENAME_NOREPLACE : 0;
  if (syscall(SYS_renameat2, source_fd, staged, target_fd, target, flags) != 0) {
    rc = errno;
    if (rc == ENOSYS || rc == EPERM || (no_replace && rc == EINVAL)) rc = ENOTSUP;
  }
  dir_release(target_dir);
  dir_release(source);
  return rc;
}

int re_dir_publish_file_between(re_dir *source, const char *source_name, re_file *identity_file, re_dir *target_dir, const char *target_name, int no_replace) {
  if (!valid_name(source_name) || !valid_name(target_name) || !source || !target_dir || !identity_file) return EINVAL;
  int rc = re_dir_assert_private(source);
  if (rc) return rc;
  rc = re_dir_assert_private(target_dir);
  if (rc) return rc;

  int source_fd = -1, target_fd = -1, file_fd = -1;
  rc = dir_acquire(source, &source_fd);
  if (rc) return rc;
  rc = dir_acquire(target_dir, &target_fd);
  if (rc) { dir_release(source); return rc; }
  rc = file_acquire(identity_file, &file_fd);
  if (rc) { dir_release(target_dir); dir_release(source); return rc; }

  struct stat pinned, named;
  if (fstat(file_fd, &pinned) != 0) rc = errno;
  else if (!S_ISREG(pinned.st_mode)) rc = EINVAL;
  else if (fstatat(source_fd, source_name, &named, AT_SYMLINK_NOFOLLOW) != 0) rc = errno;
  else if (!S_ISREG(named.st_mode) || named.st_dev != pinned.st_dev || named.st_ino != pinned.st_ino) rc = ESTALE;
  else {
    unsigned int flags = no_replace ? RENAME_NOREPLACE : 0;
    if (syscall(SYS_renameat2, source_fd, source_name, target_fd, target_name, flags) != 0) {
      rc = errno;
      if (rc == ENOSYS || rc == EPERM || (no_replace && rc == EINVAL)) rc = ENOTSUP;
    } else {
      struct stat moved;
      if (fstatat(target_fd, target_name, &moved, AT_SYMLINK_NOFOLLOW) != 0) rc = errno;
      else if (!S_ISREG(moved.st_mode) || moved.st_dev != pinned.st_dev || moved.st_ino != pinned.st_ino) rc = ESTALE;
    }
  }
  file_release(identity_file);
  dir_release(target_dir);
  dir_release(source);
  return rc;
}

int re_dir_unlink(re_dir *dir, const char *name) {
  if (!valid_name(name)) return EINVAL;
  int fd, rc = dir_acquire(dir, &fd);
  if (rc) return rc;
  if (unlinkat(fd, name, 0) != 0) rc = errno;
  dir_release(dir);
  return rc;
}

int re_dir_rmdir(re_dir *dir, const char *name) {
  if (!valid_name(name)) return EINVAL;
  int fd, rc = dir_acquire(dir, &fd);
  if (rc) return rc;
  if (unlinkat(fd, name, AT_REMOVEDIR) != 0) rc = errno;
  dir_release(dir);
  return rc;
}

static int make_private_tombstone(char name[48]) {
  unsigned char random_bytes[16];
  size_t offset = 0;
  while (offset < sizeof(random_bytes)) {
    ssize_t count = getrandom(random_bytes + offset, sizeof(random_bytes) - offset, 0);
    if (count < 0) {
      if (errno == EINTR) continue;
      return errno;
    }
    if (count == 0) return EIO;
    offset += (size_t)count;
  }
  static const char hex[] = "0123456789abcdef";
  memcpy(name, ".re-pin-", 8);
  for (size_t i = 0; i < sizeof(random_bytes); ++i) {
    name[8 + i * 2] = hex[random_bytes[i] >> 4];
    name[9 + i * 2] = hex[random_bytes[i] & 0x0f];
  }
  name[40] = '\0';
  return 0;
}

static int same_inode_type(const struct stat *a, const struct stat *b, int directory) {
  return a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
    (directory ? (S_ISDIR(a->st_mode) && S_ISDIR(b->st_mode))
               : (S_ISREG(a->st_mode) && S_ISREG(b->st_mode)));
}

static int same_file_snapshot(const struct stat *a, const struct stat *b) {
  return S_ISREG(a->st_mode) && S_ISREG(b->st_mode) &&
    a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
    a->st_size == b->st_size && a->st_mode == b->st_mode &&
    a->st_mtim.tv_sec == b->st_mtim.tv_sec &&
    a->st_mtim.tv_nsec == b->st_mtim.tv_nsec &&
    a->st_ctim.tv_sec == b->st_ctim.tv_sec &&
    a->st_ctim.tv_nsec == b->st_ctim.tv_nsec;
}

/*
 * Linux has no compare-and-unlink syscall. This protocol moves the current
 * basename to an unguessable same-directory tombstone, verifies the moved
 * inode against the retained descriptor, and only then unlinks the tombstone.
 * It requires a service-private directory and its cooperative cross-process
 * flock. It is not a defense against a malicious same-UID process that ignores
 * the lock and can mutate the private namespace.
 */
static int pinned_remove(re_dir *parent, const char *name, int directory,
                         re_file *identity_file, re_dir *identity_directory,
                         re_pinned_remove_outcome *outcome) {
  if (!outcome) return EINVAL;
  *outcome = RE_PINNED_UNCERTAIN;
  if (!valid_name(name) || !parent || (directory ? !identity_directory : !identity_file)) return EINVAL;
  int rc = re_dir_assert_private(parent);
  if (rc) return rc;
  rc = re_dir_assert_locked(parent);
  if (rc) return rc;

  int parent_fd = -1, identity_fd = -1;
  rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  if (directory) rc = dir_acquire(identity_directory, &identity_fd);
  else rc = file_acquire(identity_file, &identity_fd);
  if (rc) { dir_release(parent); return rc; }

  struct stat pinned, named;
  if (fstat(identity_fd, &pinned) != 0) rc = errno;
  else if (directory ? !S_ISDIR(pinned.st_mode) : !S_ISREG(pinned.st_mode)) rc = EINVAL;
  else if (fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) { *outcome = RE_PINNED_ABSENT; rc = 0; }
    else rc = errno;
  } else if (!same_inode_type(&pinned, &named, directory)) {
    *outcome = RE_PINNED_STALE;
    rc = 0;
  } else {
    char tombstone[48];
    rc = make_private_tombstone(tombstone);
    if (!rc) {
      if (syscall(SYS_renameat2, parent_fd, name, parent_fd, tombstone, RENAME_NOREPLACE) != 0) {
        if (errno == ENOENT) { *outcome = RE_PINNED_ABSENT; rc = 0; }
        else rc = (errno == ENOSYS || errno == EPERM || errno == EINVAL) ? ENOTSUP : errno;
      } else {
#ifdef RE_TESTING
        int inject_tombstone_swap = 0;
        pthread_mutex_lock(&parent->mutex);
        if (parent->test_swap_pinned_tombstone_after_rename) {
          parent->test_swap_pinned_tombstone_after_rename = 0;
          inject_tombstone_swap = 1;
        }
        pthread_mutex_unlock(&parent->mutex);
        if (inject_tombstone_swap) {
          if (syscall(SYS_renameat2, parent_fd, tombstone, parent_fd,
                      ".re-pinned-test-displaced", RENAME_NOREPLACE) != 0) {
            *outcome = RE_PINNED_UNCERTAIN;
          } else {
            int replacement_fd = openat2_call(parent_fd, tombstone,
              O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
            if (replacement_fd < 0) {
              *outcome = RE_PINNED_UNCERTAIN;
            } else {
              const char replacement[] = "replacement-after-rename";
              ssize_t count = write(replacement_fd, replacement, sizeof(replacement) - 1);
              *outcome = RE_PINNED_REMOVED; /* Sentinel: continue into moved-inode verification. */
              if (count != (ssize_t)(sizeof(replacement) - 1) || fsync(replacement_fd) != 0) {
                *outcome = RE_PINNED_UNCERTAIN;
              }
              if (close(replacement_fd) != 0) *outcome = RE_PINNED_UNCERTAIN;
            }
          }
        }
#endif
        struct stat moved;
        if (
#ifdef RE_TESTING
            inject_tombstone_swap && *outcome == RE_PINNED_UNCERTAIN
#else
            0
#endif
        ) {
          rc = 0;
        } else if (fstatat(parent_fd, tombstone, &moved, AT_SYMLINK_NOFOLLOW) != 0) {
          *outcome = RE_PINNED_UNCERTAIN;
          rc = 0;
        } else if (!same_inode_type(&pinned, &moved, directory)) {
          /* Never delete a replacement. Restore it only if the original name is still vacant. */
          if (syscall(SYS_renameat2, parent_fd, tombstone, parent_fd, name, RENAME_NOREPLACE) != 0) {
            *outcome = RE_PINNED_UNCERTAIN; /* Preserve the unexpected occupant under its tombstone. */
          } else {
            *outcome = RE_PINNED_STALE;
          }
          rc = 0;
        } else if (unlinkat(parent_fd, tombstone, directory ? AT_REMOVEDIR : 0) != 0) {
          /* A nonempty directory is safely restored; other ambiguous outcomes retain evidence. */
          if (directory && errno == ENOTEMPTY &&
              syscall(SYS_renameat2, parent_fd, tombstone, parent_fd, name, RENAME_NOREPLACE) == 0) {
            *outcome = RE_PINNED_STALE;
          } else {
            *outcome = RE_PINNED_UNCERTAIN;
          }
          rc = 0;
        } else {
          int sync_rc;
          do { sync_rc = fsync(parent_fd); } while (sync_rc != 0 && errno == EINTR);
          *outcome = sync_rc == 0 ? RE_PINNED_REMOVED : RE_PINNED_UNCERTAIN;
          rc = 0; /* An fsync error is a typed uncertain outcome, not a blind retry signal. */
        }
      }
    }
  }

  if (directory) dir_release(identity_directory);
  else file_release(identity_file);
  dir_release(parent);
  return rc;
}

int re_dir_unlink_pinned(re_dir *dir, const char *name, re_file *identity_file,
                         re_pinned_remove_outcome *outcome) {
  return pinned_remove(dir, name, 0, identity_file, NULL, outcome);
}

int re_dir_rmdir_pinned(re_dir *dir, const char *name, re_dir *identity_directory,
                        re_pinned_remove_outcome *outcome) {
  return pinned_remove(dir, name, 1, NULL, identity_directory, outcome);
}

static int tombstone_component_valid(const char *name) {
  return valid_name(name) && strncmp(name, ".re-tombstone-", 14) == 0;
}

static int pinned_move_to_named_tombstone(re_dir *parent, const char *name,
    const char *tombstone_name, int directory, re_file *identity_file,
    re_dir *identity_directory, re_pinned_move_outcome *outcome) {
  if (!outcome) return EINVAL;
  *outcome = RE_PINNED_MOVE_UNCERTAIN;
  if (!valid_name(name) || !tombstone_component_valid(tombstone_name) ||
      !parent || (directory ? !identity_directory : !identity_file) ||
      strcmp(name, tombstone_name) == 0) return EINVAL;
  int rc = re_dir_assert_private(parent);
  if (rc) return rc;
  rc = re_dir_assert_locked(parent);
  if (rc) return rc;
  int parent_fd = -1, identity_fd = -1;
  rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  if (directory) rc = dir_acquire(identity_directory, &identity_fd);
  else rc = file_acquire(identity_file, &identity_fd);
  if (rc) { dir_release(parent); return rc; }
  struct stat pinned, named;
  if (fstat(identity_fd, &pinned) != 0) rc = errno;
  else if (directory ? !S_ISDIR(pinned.st_mode) : !S_ISREG(pinned.st_mode)) rc = EINVAL;
  else if (!directory && (!identity_file->has_opened_stat ||
      !same_file_snapshot(&identity_file->opened_stat, &pinned))) rc = ESTALE;
  else if (fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) { *outcome = RE_PINNED_MOVE_ABSENT; rc = 0; }
    else rc = errno;
  } else if (!same_inode_type(&pinned, &named, directory)) {
    *outcome = RE_PINNED_MOVE_STALE;
    rc = 0;
  } else {
#ifdef RE_TESTING
    rc = test_swap_source_before_move(parent, parent_fd, name);
#endif
    if (!rc && syscall(SYS_renameat2, parent_fd, name, parent_fd,
                       tombstone_name, RENAME_NOREPLACE) != 0) {
      rc = (errno == ENOSYS || errno == EPERM || errno == EINVAL) ? ENOTSUP : errno;
    } else if (!rc) {
      if (directory) native_test_failpoint("directory_tombstone_after_rename_before_parent_fsync");
      else native_test_failpoint("file_tombstone_after_rename_before_parent_fsync");
      int sync_rc;
      do { sync_rc = fsync(parent_fd); } while (sync_rc != 0 && errno == EINTR);
      if (directory) native_test_failpoint("directory_tombstone_after_parent_fsync");
      else native_test_failpoint("file_tombstone_after_parent_fsync");
      struct stat moved;
      if (fstatat(parent_fd, tombstone_name, &moved, AT_SYMLINK_NOFOLLOW) != 0) {
        *outcome = RE_PINNED_MOVE_UNCERTAIN;
      } else if (!same_inode_type(&pinned, &moved, directory)) {
        /* A same-UID actor changed the source after the pre-rename identity check.
         * Restore the displaced occupant with NOREPLACE; never overwrite a new
         * target occupant. Keep the tombstone if restoration cannot be proven. */
        struct stat source_now, restored;
        if (fstatat(parent_fd, name, &source_now, AT_SYMLINK_NOFOLLOW) != 0 &&
            errno == ENOENT &&
            syscall(SYS_renameat2, parent_fd, tombstone_name, parent_fd,
                    name, RENAME_NOREPLACE) == 0) {
          int restore_sync;
          do { restore_sync = fsync(parent_fd); } while (restore_sync != 0 && errno == EINTR);
          if (restore_sync == 0 &&
              fstatat(parent_fd, name, &restored, AT_SYMLINK_NOFOLLOW) == 0 &&
              same_inode_type(&moved, &restored, directory) && sync_rc == 0) {
            *outcome = RE_PINNED_MOVE_STALE;
          } else {
            *outcome = RE_PINNED_MOVE_UNCERTAIN;
          }
        } else {
          *outcome = RE_PINNED_MOVE_UNCERTAIN;
        }
      } else {
        *outcome = sync_rc == 0 ? RE_PINNED_MOVE_MOVED : RE_PINNED_MOVE_UNCERTAIN;
      }
      rc = 0; /* Uncertain tombstones are retained; callers must reconcile, never retry blindly. */
    }
  }
  if (directory) dir_release(identity_directory); else file_release(identity_file);
  dir_release(parent);
  return rc;
}

static int pinned_unlink_named_tombstone(re_dir *parent, const char *tombstone_name,
    int directory, re_file *identity_file, re_dir *identity_directory,
    re_pinned_remove_outcome *outcome) {
  if (!outcome) return EINVAL;
  *outcome = RE_PINNED_UNCERTAIN;
  if (!tombstone_component_valid(tombstone_name) || !parent ||
      (directory ? !identity_directory : !identity_file)) return EINVAL;
  int rc = re_dir_assert_private(parent);
  if (rc) return rc;
  rc = re_dir_assert_locked(parent);
  if (rc) return rc;
  int parent_fd = -1, identity_fd = -1;
  rc = dir_acquire(parent, &parent_fd);
  if (rc) return rc;
  if (directory) rc = dir_acquire(identity_directory, &identity_fd);
  else rc = file_acquire(identity_file, &identity_fd);
  if (rc) { dir_release(parent); return rc; }
  struct stat pinned, named;
  if (fstat(identity_fd, &pinned) != 0) rc = errno;
  else if (directory ? !S_ISDIR(pinned.st_mode) : !S_ISREG(pinned.st_mode)) rc = EINVAL;
  else if (!directory && (!identity_file->has_opened_stat ||
      !same_file_snapshot(&identity_file->opened_stat, &pinned))) rc = ESTALE;
  else if (fstatat(parent_fd, tombstone_name, &named, AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) { *outcome = RE_PINNED_ABSENT; rc = 0; }
    else rc = errno;
  } else if (!same_inode_type(&pinned, &named, directory)) {
    *outcome = RE_PINNED_STALE;
    rc = 0;
  } else {
    if (directory) native_test_failpoint("directory_tombstone_before_rmdir");
    if (unlinkat(parent_fd, tombstone_name, directory ? AT_REMOVEDIR : 0) != 0) {
      if (directory && errno == ENOTEMPTY) *outcome = RE_PINNED_STALE;
      else *outcome = RE_PINNED_UNCERTAIN;
      rc = 0;
    } else {
      if (directory) native_test_failpoint("directory_tombstone_after_rmdir_before_parent_fsync");
      int sync_rc;
      do { sync_rc = fsync(parent_fd); } while (sync_rc != 0 && errno == EINTR);
      if (directory) native_test_failpoint("directory_tombstone_after_parent_fsync");
      *outcome = sync_rc == 0 ? RE_PINNED_REMOVED : RE_PINNED_UNCERTAIN;
      rc = 0;
    }
  }
  if (directory) dir_release(identity_directory); else file_release(identity_file);
  dir_release(parent);
  return rc;
}

int re_dir_move_pinned_to_tombstone(re_dir *dir, const char *name,
    const char *tombstone_name, re_file *identity_file, re_pinned_move_outcome *outcome) {
  return pinned_move_to_named_tombstone(dir, name, tombstone_name, 0, identity_file, NULL, outcome);
}
int re_dir_move_directory_to_tombstone(re_dir *dir, const char *name,
    const char *tombstone_name, re_dir *identity_directory, re_pinned_move_outcome *outcome) {
  return pinned_move_to_named_tombstone(dir, name, tombstone_name, 1, NULL, identity_directory, outcome);
}
int re_dir_unlink_pinned_tombstone(re_dir *dir, const char *tombstone_name,
    re_file *identity_file, re_pinned_remove_outcome *outcome) {
  return pinned_unlink_named_tombstone(dir, tombstone_name, 0, identity_file, NULL, outcome);
}
int re_dir_rmdir_pinned_tombstone(re_dir *dir, const char *tombstone_name,
    re_dir *identity_directory, re_pinned_remove_outcome *outcome) {
  return pinned_unlink_named_tombstone(dir, tombstone_name, 1, NULL, identity_directory, outcome);
}
int re_dir_sync(re_dir *dir) {
  int fd, rc = dir_acquire(dir, &fd);
  if (rc) return rc;
  int sync_rc;
  do { sync_rc = fsync(fd); } while (sync_rc != 0 && errno == EINTR);
  if (sync_rc != 0) rc = errno;
  dir_release(dir);
  return rc;
}

int re_dir_close(re_dir *dir) {
  if (!dir) return EINVAL;
  pthread_mutex_lock(&dir->mutex);
  if (dir->state == CAP_CLOSED) { int e = dir->close_error; pthread_mutex_unlock(&dir->mutex); return e; }
  if (dir->state == CAP_CLOSING) {
    while (dir->state != CAP_CLOSED) pthread_cond_wait(&dir->changed, &dir->mutex);
    int e = dir->close_error; pthread_mutex_unlock(&dir->mutex); return e;
  }
  dir->state = CAP_CLOSING;
  while (dir->active) pthread_cond_wait(&dir->changed, &dir->mutex);
  int fd = dir->fd; dir->fd = -1;
  int lock_fd = dir->lock_fd; dir->lock_fd = -1;
  pthread_mutex_unlock(&dir->mutex);
  int close_error = 0;
  if (lock_fd >= 0 && close(lock_fd) != 0) close_error = errno;
  int close_rc = close(fd);
  if (close_rc != 0 && !close_error) close_error = errno;
  pthread_mutex_lock(&dir->mutex);
  dir->close_error = close_error; dir->state = CAP_CLOSED;
  pthread_cond_broadcast(&dir->changed);
  pthread_mutex_unlock(&dir->mutex);
  return close_error;
}

int re_dir_destroy(re_dir *dir) {
  if (!dir) return EINVAL;
  pthread_mutex_lock(&dir->mutex);
  int ready = dir->state == CAP_CLOSED && dir->active == 0;
  pthread_mutex_unlock(&dir->mutex);
  if (!ready) return EBUSY;
  pthread_cond_destroy(&dir->changed);
  pthread_mutex_destroy(&dir->mutex);
  free(dir);
  return 0;
}

int re_file_destroy(re_file *file) {
  if (!file) return EINVAL;
  pthread_mutex_lock(&file->mutex);
  int ready = file->state == CAP_CLOSED && file->active == 0;
  pthread_mutex_unlock(&file->mutex);
  if (!ready) return EBUSY;
  pthread_cond_destroy(&file->changed);
  pthread_mutex_destroy(&file->mutex);
  free(file);
  return 0;
}

#ifdef RE_TESTING
int re_dir_test_hold(re_dir *dir, pthread_barrier_t *barrier) {
  int fd, rc = dir_acquire(dir, &fd);
  (void)fd;
  if (rc) return rc;
  int barrier_rc = pthread_barrier_wait(barrier);
  if (barrier_rc != 0 && barrier_rc != PTHREAD_BARRIER_SERIAL_THREAD) rc = barrier_rc;
  struct timespec pause = { .tv_sec = 0, .tv_nsec = 100000000L };
  while (nanosleep(&pause, &pause) != 0 && errno == EINTR) {}
  dir_release(dir);
  return rc;
}
#endif

int re_dir_list(re_dir *dir, char ***names, size_t *count) {
  if (!names || !count) return EINVAL;
  *names = NULL;
  *count = 0;
  int dirfd, rc = dir_acquire(dir, &dirfd);
  if (rc) return rc;
  int scanfd = openat2_call(dirfd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
  if (scanfd < 0) { rc = errno; dir_release(dir); return rc; }
  DIR *stream = fdopendir(scanfd);
  if (!stream) { rc = errno; close(scanfd); dir_release(dir); return rc; }

  char **items = NULL;
  size_t used = 0, capacity = 0;
  errno = 0;
  struct dirent *entry;
  while ((entry = readdir(stream)) != NULL) {
    if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) continue;
    if (!valid_name(entry->d_name)) { rc = EINVAL; break; }
    if (used == capacity) {
      size_t next_capacity = capacity ? capacity * 2 : 8;
      char **next = realloc(items, next_capacity * sizeof(*items));
      if (!next) { rc = ENOMEM; break; }
      items = next;
      capacity = next_capacity;
    }
    items[used] = strdup(entry->d_name);
    if (!items[used]) { rc = ENOMEM; break; }
    used++;
    errno = 0;
  }
  if (!rc && errno) rc = errno;
  if (closedir(stream) != 0 && !rc) rc = errno;
  dir_release(dir);
  if (rc) {
    for (size_t i = 0; i < used; ++i) free(items[i]);
    free(items);
    return rc;
  }
  *names = items;
  *count = used;
  return 0;
}

void re_dir_list_free(char **names, size_t count) {
  if (!names) return;
  for (size_t i = 0; i < count; ++i) free(names[i]);
  free(names);
}
