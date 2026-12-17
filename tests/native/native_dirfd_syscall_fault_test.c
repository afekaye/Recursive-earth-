#define _GNU_SOURCE
#include "native_dirfd_capability.h"
#include <dirent.h>
#include <pthread.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <linux/stat.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

/* Test-only linker shim. Faults are selected by operation and call index. */
enum fault_kind { NONE, WRITE, READ, FSYNC, RENAME, CLOSE, OPENAT2, UNLINKAT, READDIR, REALLOC, STRDUP, CLOSEDIR, CALLOC, MUTEX_INIT, COND_INIT, MKDIRAT };
static enum fault_kind kind;
static int fault_errno;
static unsigned after_calls;
static int short_limit;
static int zero_progress;
static int ancestor_race_enabled;
static char ancestor_race_component[64];
static char ancestor_race_original[512];
static char ancestor_race_displaced[512];
static char ancestor_race_attacker[512];

static int inject(enum fault_kind requested) {
  if (kind != requested) return 0;
  if (after_calls) { --after_calls; return 0; }
  kind = NONE; errno = fault_errno; return 1;
}
static int count_open_fds(void) {
  DIR *d = opendir("/proc/self/fd");
  if (!d) return -1;
  int count = 0;
  while (readdir(d) != NULL) count++;
  closedir(d);
  return count - 2;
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

ssize_t __real_read(int, void *, size_t);
ssize_t __wrap_read(int fd, void *buf, size_t n) {
  if (inject(READ)) return -1;
  return __real_read(fd, buf, n);
}
ssize_t __real_write(int, const void *, size_t);
ssize_t __wrap_write(int fd, const void *buf, size_t n) {
  if (inject(WRITE)) return -1;
  if (zero_progress) { zero_progress = 0; return 0; }
  if (short_limit > 0 && n > (size_t)short_limit) n = (size_t)short_limit;
  return __real_write(fd, buf, n);
}
void *__real_calloc(size_t, size_t);
void *__wrap_calloc(size_t n, size_t size) { if (inject(CALLOC)) return NULL; return __real_calloc(n, size); }
int __real_pthread_mutex_init(pthread_mutex_t *, const pthread_mutexattr_t *);
int __wrap_pthread_mutex_init(pthread_mutex_t *m, const pthread_mutexattr_t *a) { if (inject(MUTEX_INIT)) return fault_errno; return __real_pthread_mutex_init(m, a); }
int __real_pthread_cond_init(pthread_cond_t *, const pthread_condattr_t *);
int __wrap_pthread_cond_init(pthread_cond_t *c, const pthread_condattr_t *a) { if (inject(COND_INIT)) return fault_errno; return __real_pthread_cond_init(c, a); }
void *__real_realloc(void *, size_t);
void *__wrap_realloc(void *p, size_t n) { if (inject(REALLOC)) { errno = fault_errno; return NULL; } return __real_realloc(p, n); }
char *__real_strdup(const char *);
char *__wrap_strdup(const char *s) { if (inject(STRDUP)) { errno = fault_errno; return NULL; } return __real_strdup(s); }
struct dirent *__real_readdir(DIR *);
struct dirent *__wrap_readdir(DIR *d) { if (inject(READDIR)) return NULL; return __real_readdir(d); }
int __real_closedir(DIR *);
int __wrap_closedir(DIR *d) { if (kind == CLOSEDIR && after_calls == 0) { kind = NONE; int rc = __real_closedir(d); if (rc) return rc; errno = fault_errno; return -1; } if (kind == CLOSEDIR && after_calls) --after_calls; return __real_closedir(d); }
int __real_mkdirat(int, const char *, mode_t);
int __wrap_mkdirat(int fd, const char *name, mode_t mode) { if (inject(MKDIRAT)) return -1; return __real_mkdirat(fd, name, mode); }
int __real_unlinkat(int, const char *, int);
int __wrap_unlinkat(int fd, const char *name, int flags) { if (inject(UNLINKAT)) return -1; return __real_unlinkat(fd, name, flags); }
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
  if (number == SYS_statx) {
    int dirfd = va_arg(ap, int);
    const char *pathname = va_arg(ap, const char *);
    int flags = va_arg(ap, int);
    unsigned int mask = va_arg(ap, unsigned int);
    struct statx *metadata = va_arg(ap, struct statx *);
    va_end(ap);
    return __real_syscall(number, dirfd, pathname, flags, mask, metadata);
  }
  if (number == SYS_renameat2) {
    int oldfd = va_arg(ap, int); const char *oldname = va_arg(ap, const char *);
    int newfd = va_arg(ap, int); const char *newname = va_arg(ap, const char *);
    unsigned flags = va_arg(ap, unsigned); va_end(ap);
    if (inject(RENAME)) return -1;
    return __real_syscall(number, oldfd, oldname, newfd, newname, flags);
  }
  if (number == SYS_openat2) {
    if (inject(OPENAT2)) { va_end(ap); return -1; }
    int fd = va_arg(ap, int); const char *name = va_arg(ap, const char *);
    const struct open_how *how = va_arg(ap, const struct open_how *);
    size_t size = va_arg(ap, size_t); va_end(ap);
    long opened = __real_syscall(number, fd, name, how, size);
    /*
     * Deterministic traversal race: after the trusted component has been
     * opened but before the caller opens its child, replace the pathname with
     * a symlink. The next traversal step must use the already-open descriptor.
     */
    if (opened >= 0 && ancestor_race_enabled &&
        strcmp(name, ancestor_race_component) == 0) {
      ancestor_race_enabled = 0;
      if (rename(ancestor_race_original, ancestor_race_displaced) != 0 ||
          symlink(ancestor_race_attacker, ancestor_race_original) != 0) {
        int saved = errno;
        close((int)opened);
        errno = saved;
        return -1;
      }
    }
    return opened;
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

  /* Prove descriptor-relative traversal survives a parent-name swap mid-walk. */
  char race_path[512], race_sub[512], race_attacker_sub[512], race_proof[512], race_attacker_proof[512];
  snprintf(ancestor_race_original, sizeof(ancestor_race_original), "%s/trusted", root);
  snprintf(ancestor_race_displaced, sizeof(ancestor_race_displaced), "%s/trusted-displaced", root);
  snprintf(ancestor_race_attacker, sizeof(ancestor_race_attacker), "%s/attacker", root);
  snprintf(race_path, sizeof(race_path), "%s/trusted/sub", root);
  snprintf(race_sub, sizeof(race_sub), "%s/trusted-displaced/sub", root);
  snprintf(race_attacker_sub, sizeof(race_attacker_sub), "%s/attacker/sub", root);
  snprintf(race_proof, sizeof(race_proof), "%s/trusted-displaced/sub/pinned-proof", root);
  snprintf(race_attacker_proof, sizeof(race_attacker_proof), "%s/attacker/sub/pinned-proof", root);
  ok(mkdir(ancestor_race_original, 0700) == 0, "create trusted traversal component");
  ok(mkdir(race_path, 0700) == 0, "create trusted traversal child");
  ok(mkdir(ancestor_race_attacker, 0700) == 0, "create attacker traversal parent");
  ok(mkdir(race_attacker_sub, 0700) == 0, "create attacker traversal child");
  strcpy(ancestor_race_component, "trusted");
  ancestor_race_enabled = 1;
  re_dir *race_dir = NULL;
  rc_is(re_dir_open_trusted(race_path, &race_dir), 0,
        "trusted-root traversal remains anchored when ancestor name is swapped");
  ok(ancestor_race_enabled == 0, "ancestor replacement interleaving executed");
  re_file *race_file = NULL;
  rc_is(re_dir_create_exclusive(race_dir, "pinned-proof", 0600, &race_file), 0,
        "create through retained child descriptor after ancestor replacement");
  const char race_payload[] = "descriptor-pinned";
  size_t race_written = 0;
  rc_is(re_file_write(race_file, race_payload, sizeof(race_payload) - 1, &race_written), 0,
        "write through retained child descriptor");
  ok(race_written == sizeof(race_payload) - 1, "complete descriptor-pinned race proof write");
  rc_is(re_file_sync(race_file), 0, "sync descriptor-pinned race proof");
  rc_is(re_file_close(race_file), 0, "close descriptor-pinned race proof");
  rc_is(re_file_destroy(race_file), 0, "destroy descriptor-pinned race proof");
  struct stat race_stat;
  ok(stat(race_proof, &race_stat) == 0 && S_ISREG(race_stat.st_mode),
     "ancestor substitution did not redirect the retained descriptor");
  errno = 0;
  ok(stat(race_attacker_proof, &race_stat) != 0 && errno == ENOENT,
     "attacker ancestor received no descriptor-relative write");
  rc_is(re_dir_close(race_dir), 0, "close descriptor-pinned race directory");
  rc_is(re_dir_destroy(race_dir), 0, "destroy descriptor-pinned race directory");
  ok(unlink(race_proof) == 0, "remove descriptor-pinned race proof");
  ok(rmdir(race_sub) == 0, "remove displaced trusted child");
  ok(rmdir(ancestor_race_displaced) == 0, "remove displaced trusted parent");
  ok(unlink(ancestor_race_original) == 0, "remove substituted trusted symlink");
  ok(rmdir(race_attacker_sub) == 0, "remove attacker traversal child");
  ok(rmdir(ancestor_race_attacker) == 0, "remove attacker traversal parent");

  re_dir *dir = NULL;
  rc_is(re_dir_open_trusted(root, &dir), 0, "open pinned test directory");
  rc_is(re_dir_assert_private(dir), 0, "private root accepted for quarantine publish");
  rc_is(re_dir_mkdir(dir, "quarantine", 0700), 0, "create private quarantine directory");
  re_dir *quarantine = NULL;
  rc_is(re_dir_open_child(dir, "quarantine", &quarantine), 0, "open private quarantine directory");
  rc_is(re_dir_assert_private(quarantine), 0, "private quarantine child accepted");
  re_file *quarantine_source = NULL;
  rc_is(re_dir_create_exclusive(dir, "quarantine-fault.tmp", 0600, &quarantine_source), 0, "create cross-directory rename source");
  const unsigned char quarantine_bytes[] = "cross-directory-rename-fault";
  size_t quarantine_written = 0;
  rc_is(re_file_write(quarantine_source, quarantine_bytes, sizeof(quarantine_bytes) - 1, &quarantine_written), 0, "write cross-directory rename source");
  ok(quarantine_written == sizeof(quarantine_bytes) - 1, "complete cross-directory rename source write");
  rc_is(re_file_sync(quarantine_source), 0, "sync cross-directory rename source");
  rc_is(re_file_close(quarantine_source), 0, "close cross-directory rename source");
  rc_is(re_file_destroy(quarantine_source), 0, "destroy cross-directory rename source handle");
  arm(RENAME, EIO, 0);
  rc_is(re_dir_publish_between(dir, "quarantine-fault.tmp", quarantine, "quarantine-fault.tmp", 1), EIO, "propagate cross-directory rename EIO");
  rc_is(re_dir_publish_between(dir, "quarantine-fault.tmp", quarantine, "quarantine-fault.tmp", 1), 0, "retry cross-directory rename after one-shot fault");
  rc_is(re_dir_sync(dir), 0, "sync source directory after cross-directory rename");
  rc_is(re_dir_sync(quarantine), 0, "sync quarantine directory after cross-directory rename");
  re_file *quarantine_moved = NULL;
  rc_is(re_dir_open_read(quarantine, "quarantine-fault.tmp", &quarantine_moved), 0, "open moved quarantine object");
  unsigned char quarantine_read[64] = {0}; size_t quarantine_got = 0;
  rc_is(re_file_read(quarantine_moved, quarantine_read, sizeof(quarantine_read), &quarantine_got), 0, "read moved quarantine object");
  ok(quarantine_got == sizeof(quarantine_bytes) - 1 && memcmp(quarantine_read, quarantine_bytes, quarantine_got) == 0, "cross-directory rename retained original bytes");
  rc_is(re_file_close(quarantine_moved), 0, "close moved quarantine object");
  rc_is(re_file_destroy(quarantine_moved), 0, "destroy moved quarantine object handle");
  rc_is(re_dir_unlink(quarantine, "quarantine-fault.tmp"), 0, "remove moved quarantine object");
  rc_is(re_dir_sync(quarantine), 0, "sync emptied quarantine directory");
  rc_is(re_dir_close(quarantine), 0, "close quarantine capability");
  rc_is(re_dir_destroy(quarantine), 0, "destroy quarantine capability");
  rc_is(re_dir_rmdir(dir, "quarantine"), 0, "remove empty quarantine directory");
  rc_is(re_dir_mkdir(dir, "sub", 0700), 0, "create child for capability-wrap failure tests");
  arm(MKDIRAT, ENOSPC, 0);
  rc_is(re_dir_mkdir(dir, "mkdir-full", 0700), ENOSPC, "propagate mkdirat ENOSPC");
  re_dir *mkdir_child = NULL;
  rc_is(re_dir_open_child(dir, "mkdir-full", &mkdir_child), ENOENT, "mkdirat ENOSPC creates no directory");
  arm(MKDIRAT, EIO, 0);
  rc_is(re_dir_mkdir(dir, "mkdir-io", 0700), EIO, "propagate mkdirat EIO");
  rc_is(re_dir_open_child(dir, "mkdir-io", &mkdir_child), ENOENT, "mkdirat EIO creates no directory");
  arm(OPENAT2, EIO, 0);
  rc_is(re_dir_mkdir(dir, "mkdir-rollback", 0700), EIO, "propagate post-mkdir openat2 EIO");
  rc_is(re_dir_open_child(dir, "mkdir-rollback", &mkdir_child), ENOENT, "post-mkdir validation failure rolls back empty directory");
  arm(OPENAT2, ENOSYS, 0);
  rc_is(re_dir_mkdir(dir, "mkdir-unsupported", 0700), ENOTSUP, "unsupported openat2 during mkdir fails closed");
  rc_is(re_dir_open_child(dir, "mkdir-unsupported", &mkdir_child), ENOENT, "unsupported openat2 during mkdir rolls back empty directory");
  rc_is(re_dir_mkdir(dir, "rmdir-test", 0700), 0, "create rmdir fault target");
  re_file *file = NULL;
  rc_is(re_dir_create_exclusive(dir, "payload.tmp", 0600, &file), 0, "create payload");
  const unsigned char payload[] = "partial-progress-must-be-looped";
  short_limit = 3;
  rc_is(write_all(file, payload, sizeof(payload)-1), 0, "complete repeated short writes");
  short_limit = 0;

  size_t written = 77;
  arm(READ, EINTR, 0); /* read retry is tested against the opened file below */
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

  arm(FSYNC, EINTR, 0);
  rc_is(re_file_sync(file), 0, "retry interrupted file fsync");
  arm(FSYNC, EIO, 0);
  rc_is(re_file_sync(file), EIO, "propagate file fsync EIO");
  arm(FSYNC, ENOSPC, 0);
  rc_is(re_file_sync(file), ENOSPC, "propagate file fsync ENOSPC");
  rc_is(re_file_sync(file), 0, "file fsync recovers after one-shot fault");
  rc_is(re_file_close(file), 0, "close payload");
  rc_is(re_file_destroy(file), 0, "destroy payload capability");

  struct stat st;
  /* Read failures, EINTR retry, and fail-closed unsupported openat2. */
  rc_is(re_dir_open_read(dir, "payload.tmp", &file), 0, "open payload for read tests");
  unsigned char readbuf[8]; size_t got = 0;
  arm(READ, EINTR, 0);
  rc_is(re_file_read(file, readbuf, sizeof(readbuf), &got), 0, "retry interrupted read");
  arm(READ, EIO, 0);
  rc_is(re_file_read(file, readbuf, sizeof(readbuf), &got), EIO, "propagate read EIO");
  rc_is(re_file_close(file), 0, "close read capability");
  rc_is(re_file_destroy(file), 0, "destroy read capability");
  arm(OPENAT2, ENOSYS, 0);
  file = NULL;
  rc_is(re_dir_open_read(dir, "payload.tmp", &file), ENOTSUP, "unsupported openat2 ENOSYS fails closed");
  ok(file == NULL, "ENOSYS openat2 returns no capability");
  arm(OPENAT2, EPERM, 0);
  file = NULL;
  rc_is(re_dir_open_read(dir, "payload.tmp", &file), ENOTSUP, "unsupported/blocked openat2 fails closed");
  ok(file == NULL, "failed openat2 does not return a capability");

  rc_is(re_dir_create_exclusive(dir, "unlink.tmp", 0600, &file), 0, "create unlink target");
  rc_is(re_file_close(file), 0, "close unlink target");
  rc_is(re_file_destroy(file), 0, "destroy unlink target");
  arm(UNLINKAT, EIO, 0);
  rc_is(re_dir_unlink(dir, "unlink.tmp"), EIO, "propagate unlinkat EIO");
  char unlink_path[512]; snprintf(unlink_path, sizeof(unlink_path), "%s/unlink.tmp", root);
  ok(stat(unlink_path, &st) == 0, "failed unlink preserves entry");
  rc_is(re_dir_unlink(dir, "unlink.tmp"), 0, "unlink succeeds after one-shot fault");
  rc_is(re_dir_create_exclusive(dir, "unlink-full.tmp", 0600, &file), 0, "create ENOSPC unlink target");
  rc_is(re_file_close(file), 0, "close ENOSPC unlink target");
  rc_is(re_file_destroy(file), 0, "destroy ENOSPC unlink target");
  arm(UNLINKAT, ENOSPC, 0);
  rc_is(re_dir_unlink(dir, "unlink-full.tmp"), ENOSPC, "propagate unlinkat ENOSPC");
  char unlink_full_path[512]; snprintf(unlink_full_path, sizeof(unlink_full_path), "%s/unlink-full.tmp", root);
  ok(stat(unlink_full_path, &st) == 0, "ENOSPC unlink preserves entry");
  rc_is(re_dir_unlink(dir, "unlink-full.tmp"), 0, "unlink succeeds after ENOSPC clears");

  /* Enumeration failures must not publish partial arrays or leak the scan fd. */
  arm(READDIR, EIO, 0);
  char **listed = (char **)1; size_t listed_count = 99;
  rc_is(re_dir_list(dir, &listed, &listed_count), EIO, "propagate readdir EIO");
  ok(listed == NULL && listed_count == 0, "failed enumeration publishes no partial result");
  int list_fd_before = count_open_fds();
  arm(READDIR, EIO, 3);
  rc_is(re_dir_list(dir, &listed, &listed_count), EIO, "propagate readdir EIO after partial enumeration");
  ok(listed == NULL && listed_count == 0, "mid-enumeration failure discards partial result");
  ok(count_open_fds() == list_fd_before, "mid-enumeration failure closes scan descriptor");
  arm(REALLOC, ENOMEM, 0);
  rc_is(re_dir_list(dir, &listed, &listed_count), ENOMEM, "propagate enumeration realloc ENOMEM");
  ok(listed == NULL && listed_count == 0, "allocation failure publishes no partial result");
  arm(STRDUP, ENOMEM, 0);
  rc_is(re_dir_list(dir, &listed, &listed_count), ENOMEM, "propagate enumeration strdup ENOMEM");
  ok(listed == NULL && listed_count == 0, "strdup failure publishes no partial result");
  arm(CLOSEDIR, EIO, 0);
  rc_is(re_dir_list(dir, &listed, &listed_count), EIO, "propagate closedir error");
  ok(listed == NULL && listed_count == 0, "closedir failure publishes no partial result");

  rc_is(re_dir_create_exclusive(dir, "rename.tmp", 0600, &file), 0, "create rename source");
  rc_is(re_file_close(file), 0, "close rename source");
  rc_is(re_file_destroy(file), 0, "destroy rename source");
  arm(RENAME, EIO, 0);
  rc_is(re_dir_publish(dir, "rename.tmp", "published.dat", 0), EIO, "rename fails before publication");
  arm(RENAME, ENOSYS, 0);
  rc_is(re_dir_publish(dir, "rename.tmp", "published.dat", 0), ENOTSUP, "unsupported renameat2 fails closed");
  arm(RENAME, EINVAL, 0);
  rc_is(re_dir_publish(dir, "rename.tmp", "published.dat", 1), ENOTSUP, "unsupported no-replace renameat2 fails closed");
  char staged[512], target[512], ambiguous[512];
  snprintf(staged, sizeof(staged), "%s/rename.tmp", root);
  snprintf(target, sizeof(target), "%s/published.dat", root);
  snprintf(ambiguous, sizeof(ambiguous), "%s/ambiguous-close.tmp", root);
  ok(stat(staged, &st) == 0, "failed rename preserves staged source");
  errno = 0; ok(stat(target, &st) != 0 && errno == ENOENT, "failed rename leaves target absent");
  rc_is(re_dir_create_exclusive(dir, "rename-collision.src", 0600, &file), 0, "create no-replace source");
  rc_is(re_file_close(file), 0, "close no-replace source");
  rc_is(re_file_destroy(file), 0, "destroy no-replace source");
  rc_is(re_dir_create_exclusive(dir, "rename-collision.dst", 0600, &file), 0, "create no-replace destination");
  rc_is(re_file_close(file), 0, "close no-replace destination");
  rc_is(re_file_destroy(file), 0, "destroy no-replace destination");
  rc_is(re_dir_publish(dir, "rename-collision.src", "rename-collision.dst", 1), EEXIST, "no-replace publication preserves collision");
  char collision_src[512], collision_dst[512];
  snprintf(collision_src, sizeof(collision_src), "%s/rename-collision.src", root);
  snprintf(collision_dst, sizeof(collision_dst), "%s/rename-collision.dst", root);
  ok(stat(collision_src, &st) == 0 && stat(collision_dst, &st) == 0, "EEXIST preserves both source and destination");
  rc_is(re_dir_unlink(dir, "rename-collision.src"), 0, "remove no-replace source");
  rc_is(re_dir_unlink(dir, "rename-collision.dst"), 0, "remove no-replace destination");

  arm(FSYNC, EINTR, 0);
  rc_is(re_dir_sync(dir), 0, "retry interrupted directory fsync");
  arm(FSYNC, EIO, 0);
  rc_is(re_dir_sync(dir), EIO, "propagate directory fsync EIO");
  arm(FSYNC, ENOSPC, 0);
  rc_is(re_dir_sync(dir), ENOSPC, "directory fsync ENOSPC");
  rc_is(re_dir_sync(dir), 0, "directory fsync recovers after one-shot fault");

  rc_is(re_dir_create_exclusive(dir, "ambiguous-close.tmp", 0600, &file), 0, "create close-test file");
  arm(CLOSE, EINTR, 0);
  rc_is(re_file_close(file), EINTR, "ambiguous close EINTR is reported");
  rc_is(re_file_close(file), EINTR, "repeated close EINTR returns recorded result without retry");
  rc_is(re_file_destroy(file), 0, "destroy after ambiguous EINTR close");

  /* Allocation and pthread initialization failures must close the just-opened fd. */
  int fd_before = count_open_fds();
  re_dir *child = NULL;
  arm(CALLOC, ENOMEM, 0);
  rc_is(re_dir_open_child(dir, "sub", &child), ENOMEM, "dir capability calloc failure");
  ok(child == NULL && count_open_fds() == fd_before, "calloc failure closes child descriptor");
  arm(MUTEX_INIT, ENOMEM, 0);
  rc_is(re_dir_open_child(dir, "sub", &child), ENOMEM, "dir mutex initialization failure");
  ok(child == NULL && count_open_fds() == fd_before, "mutex init failure closes child descriptor");
  arm(COND_INIT, ENOMEM, 0);
  rc_is(re_dir_open_child(dir, "sub", &child), ENOMEM, "dir condition initialization failure");
  ok(child == NULL && count_open_fds() == fd_before, "condition init failure closes child descriptor");

  arm(CALLOC, ENOMEM, 0);
  file = NULL;
  rc_is(re_dir_create_exclusive(dir, "calloc-file.tmp", 0600, &file), ENOMEM, "file capability calloc failure");
  ok(file == NULL && count_open_fds() == fd_before, "file calloc failure closes descriptor");
  arm(MUTEX_INIT, ENOMEM, 0);
  rc_is(re_dir_create_exclusive(dir, "mutex-file.tmp", 0600, &file), ENOMEM, "file mutex initialization failure");
  ok(file == NULL && count_open_fds() == fd_before, "file mutex init failure closes descriptor");
  arm(COND_INIT, ENOMEM, 0);
  rc_is(re_dir_create_exclusive(dir, "cond-file.tmp", 0600, &file), ENOMEM, "file condition initialization failure");
  ok(file == NULL && count_open_fds() == fd_before, "file condition init failure closes descriptor");
  rc_is(re_dir_unlink(dir, "calloc-file.tmp"), 0, "remove failed-wrap file");
  rc_is(re_dir_unlink(dir, "mutex-file.tmp"), 0, "remove mutex-failed file");
  rc_is(re_dir_unlink(dir, "cond-file.tmp"), 0, "remove cond-failed file");
  arm(UNLINKAT, EIO, 0);
  rc_is(re_dir_rmdir(dir, "rmdir-test"), EIO, "propagate directory unlink EIO");
  rc_is(re_dir_rmdir(dir, "rmdir-test"), 0, "rmdir succeeds after one-shot fault");

  /* Re-open one more file to verify the original ambiguous EIO close behavior. */
  rc_is(re_dir_create_exclusive(dir, "ambiguous-close-eio.tmp", 0600, &file), 0, "create EIO close-test file");
  arm(CLOSE, EIO, 0);
  rc_is(re_file_close(file), EIO, "ambiguous close EIO is reported");
  rc_is(re_file_close(file), EIO, "repeated close EIO returns recorded result without retry");
  rc_is(re_file_destroy(file), 0, "destroy after ambiguous EIO close");

  rc_is(re_dir_close(dir), 0, "close directory");
  rc_is(re_dir_destroy(dir), 0, "destroy directory");
  char payload_path[512]; snprintf(payload_path, sizeof(payload_path), "%s/payload.tmp", root);
  char sub_path[512]; snprintf(sub_path, sizeof(sub_path), "%s/sub", root);
  char ambiguous_eio[512]; snprintf(ambiguous_eio, sizeof(ambiguous_eio), "%s/ambiguous-close-eio.tmp", root);
  unlink(payload_path); unlink(staged); unlink(ambiguous); unlink(ambiguous_eio); unlink(unlink_path); rmdir(sub_path);
  ok(rmdir(root) == 0, "remove test root");
  puts("PASS: descriptor-pinned ancestor replacement during traversal; read/write EINTR and EIO, write ENOSPC, short-write/zero-progress, fsync faults, unsupported openat2/renameat2 fail-closed, unlinkat EIO, readdir/realloc/strdup/closedir failures, allocation/pthread-init cleanup with fd accounting, rename failure, ambiguous close EINTR/EIO");
  return 0;
}
