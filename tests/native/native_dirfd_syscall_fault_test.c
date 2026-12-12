#define _GNU_SOURCE
#include "native_dirfd_capability.h"
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

/* Test-only linker shim. Faults are selected by operation and call index. */
enum fault_kind { NONE, WRITE, FSYNC, RENAME, CLOSE };
static enum fault_kind kind;
static int fault_errno;
static unsigned after_calls;
static int short_limit;
static int zero_progress;

static int inject(enum fault_kind requested) {
  if (kind != requested) return 0;
  if (after_calls) { --after_calls; return 0; }
  kind = NONE; errno = fault_errno; return 1;
}
static void arm(enum fault_kind k, int e, unsigned call_index) {
  kind = k; fault_errno = e; after_calls = call_index;
}
static void ok(int condition, const char *message) {
  if (!condition) { fprintf(stderr, "FAIL: %s (errno=%d %s)\n", message, errno, strerror(errno)); exit(1); }
}
static void rc_is(int actual, int expected, const char *message) {
  if (actual != expected) { fprintf(stderr, "FAIL: %s expected=%d actual=%d\n", message, expected, actual); exit(1); }
}

ssize_t __real_write(int, const void *, size_t);
ssize_t __wrap_write(int fd, const void *buf, size_t n) {
  if (inject(WRITE)) return -1;
  if (zero_progress) { zero_progress = 0; return 0; }
  if (short_limit > 0 && n > (size_t)short_limit) n = (size_t)short_limit;
  return __real_write(fd, buf, n);
}
int __real_fsync(int);
int __wrap_fsync(int fd) { if (inject(FSYNC)) return -1; return __real_fsync(fd); }
int __real_close(int);
int __wrap_close(int fd) {
  if (kind == CLOSE && after_calls == 0) {
    kind = NONE;
    if (__real_close(fd) != 0) return -1;
    errno = fault_errno;
    return -1; /* descriptor is closed despite the reported error */
  }
  if (kind == CLOSE && after_calls) --after_calls;
  return __real_close(fd);
}
long __real_syscall(long, ...);
long __wrap_syscall(long number, ...) {
  va_list ap; va_start(ap, number);
  if (number == SYS_renameat2) {
    int oldfd = va_arg(ap, int); const char *oldname = va_arg(ap, const char *);
    int newfd = va_arg(ap, int); const char *newname = va_arg(ap, const char *);
    unsigned flags = va_arg(ap, unsigned); va_end(ap);
    if (inject(RENAME)) return -1;
    return __real_syscall(number, oldfd, oldname, newfd, newname, flags);
  }
  if (number == SYS_openat2) {
    int fd = va_arg(ap, int); const char *name = va_arg(ap, const char *);
    const struct open_how *how = va_arg(ap, const struct open_how *);
    size_t size = va_arg(ap, size_t); va_end(ap);
    return __real_syscall(number, fd, name, how, size);
  }
  va_end(ap); errno = ENOSYS; return -1;
}

/* The adapter intentionally exposes POSIX short-write counts. Callers must loop. */
static int write_all(re_file *file, const unsigned char *p, size_t n) {
  size_t offset = 0;
  while (offset < n) {
    size_t done = 0; int e = re_file_write(file, p + offset, n - offset, &done);
    if (e) return e;
    if (!done) return EIO; /* no-progress must not become an infinite loop */
    offset += done;
  }
  return 0;
}

int main(void) {
  char root[] = "/tmp/re-native-fault-XXXXXX";
  ok(mkdtemp(root) != NULL, "make test root");
  re_dir *dir = NULL;
  rc_is(re_dir_open_trusted(root, &dir), 0, "open pinned test directory");
  re_file *file = NULL;
  rc_is(re_dir_create_exclusive(dir, "payload.tmp", 0600, &file), 0, "create payload");
  const unsigned char payload[] = "partial-progress-must-be-looped";
  short_limit = 3;
  rc_is(write_all(file, payload, sizeof(payload)-1), 0, "complete repeated short writes");
  short_limit = 0;

  size_t written = 77;
  arm(WRITE, EINTR, 0);
  rc_is(re_file_write(file, payload, 1, &written), 0, "retry EINTR");
  ok(written == 1, "EINTR retry completed one byte");
  arm(WRITE, EIO, 0);
  rc_is(re_file_write(file, payload, 1, &written), EIO, "propagate write EIO");
  ok(written == 0, "failed write reports no bytes");
  arm(WRITE, ENOSPC, 0);
  rc_is(re_file_write(file, payload, 1, &written), ENOSPC, "propagate write ENOSPC");
  zero_progress = 1;
  rc_is(re_file_write(file, payload, 1, &written), 0, "surface zero-progress write");
  ok(written == 0, "zero progress is observable");

  arm(FSYNC, EIO, 0);
  rc_is(re_file_sync(file), EIO, "file fsync EIO");
  rc_is(re_file_sync(file), 0, "file fsync recovers after one-shot fault");
  rc_is(re_file_close(file), 0, "close payload");
  rc_is(re_file_destroy(file), 0, "destroy payload capability");

  rc_is(re_dir_create_exclusive(dir, "rename.tmp", 0600, &file), 0, "create rename source");
  rc_is(re_file_close(file), 0, "close rename source");
  rc_is(re_file_destroy(file), 0, "destroy rename source");
  arm(RENAME, EIO, 0);
  rc_is(re_dir_publish(dir, "rename.tmp", "published.dat", 0), EIO, "rename fails before publication");
  char staged[512], target[512], ambiguous[512];
  snprintf(staged, sizeof(staged), "%s/rename.tmp", root);
  snprintf(target, sizeof(target), "%s/published.dat", root);
  snprintf(ambiguous, sizeof(ambiguous), "%s/ambiguous-close.tmp", root);
  struct stat st;
  ok(stat(staged, &st) == 0, "failed rename preserves staged source");
  errno = 0; ok(stat(target, &st) != 0 && errno == ENOENT, "failed rename leaves target absent");

  arm(FSYNC, ENOSPC, 0);
  rc_is(re_dir_sync(dir), ENOSPC, "directory fsync ENOSPC");
  rc_is(re_dir_sync(dir), 0, "directory fsync recovers after one-shot fault");

  rc_is(re_dir_create_exclusive(dir, "ambiguous-close.tmp", 0600, &file), 0, "create close-test file");
  arm(CLOSE, EIO, 0);
  rc_is(re_file_close(file), EIO, "ambiguous close reports error");
  rc_is(re_file_close(file), EIO, "repeated close returns recorded result without retry");
  rc_is(re_file_destroy(file), 0, "destroy after ambiguous close");

  rc_is(re_dir_close(dir), 0, "close directory");
  rc_is(re_dir_destroy(dir), 0, "destroy directory");
  char payload_path[512]; snprintf(payload_path, sizeof(payload_path), "%s/payload.tmp", root);
  unlink(payload_path); unlink(staged); unlink(ambiguous);
  ok(rmdir(root) == 0, "remove test root");
  puts("PASS: write EINTR/EIO/ENOSPC, short-write loop, zero-progress guard, file/directory fsync faults, pre-publication rename failure, ambiguous close and no unsafe repeated close");
  return 0;
}
