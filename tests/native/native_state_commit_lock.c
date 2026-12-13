#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <linux/limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define RE_STATE_LOCK_NAME ".recursive-earth-state-commit.lock"
#define RE_STATE_LOCK_WAIT_MAX_MS 30000U

typedef struct re_state_lock {
  int dirfd;
  int fd;
  dev_t device;
  ino_t inode;
  uint64_t generation;
  unsigned char token[16];
} re_state_lock;

static int re_lock_identity(int dirfd, int fd, dev_t device, ino_t inode) {
  struct stat opened, named;
  if (fstat(fd, &opened) < 0) return errno;
  if (fstatat(dirfd, RE_STATE_LOCK_NAME, &named, AT_SYMLINK_NOFOLLOW) < 0) return errno;
  if (!S_ISREG(opened.st_mode) || !S_ISREG(named.st_mode) ||
      opened.st_uid != geteuid() || named.st_uid != geteuid() ||
      (opened.st_mode & 0077) != 0 || (named.st_mode & 0077) != 0 ||
      opened.st_nlink != 1 || named.st_nlink != 1 ||
      opened.st_dev != device || opened.st_ino != inode ||
      named.st_dev != device || named.st_ino != inode) return ESTALE;
  return 0;
}

static int re_read_generation(int fd, uint64_t *generation) {
  unsigned char bytes[8];
  ssize_t n;
  do { n = pread(fd, bytes, sizeof(bytes), 0); } while (n < 0 && errno == EINTR);
  if (n < 0) return errno;
  if (n == 0) { *generation = 0; return 0; }
  if (n != (ssize_t)sizeof(bytes)) return EBADMSG;
  uint64_t value = 0;
  for (size_t i = 0; i < sizeof(bytes); ++i) value = (value << 8) | bytes[i];
  *generation = value;
  return 0;
}

static int re_write_generation(int fd, uint64_t generation) {
  unsigned char bytes[8];
  for (int i = 7; i >= 0; --i) { bytes[i] = (unsigned char)(generation & 0xffU); generation >>= 8; }
  size_t offset = 0;
  while (offset < sizeof(bytes)) {
    ssize_t n = pwrite(fd, bytes + offset, sizeof(bytes) - offset, (off_t)offset);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) return errno;
    if (n == 0) return EIO;
    offset += (size_t)n;
  }
  if (ftruncate(fd, (off_t)sizeof(bytes)) < 0) return errno;
  if (fsync(fd) < 0) return errno;
  return 0;
}

static int re_fill_token(unsigned char token[16]) {
  size_t offset = 0;
  while (offset < 16) {
    ssize_t n = getrandom(token + offset, 16 - offset, 0);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) return errno;
    if (n == 0) return EIO;
    offset += (size_t)n;
  }
  return 0;
}

/*
 * The caller supplies an already-open, trusted, service-private directory fd.
 * The lock inode is stable and is deliberately never unlinked. flock is
 * advisory: callers must ensure every writer uses this same protocol.
 */
int re_state_lock_acquire(int dirfd, unsigned wait_ms, re_state_lock **out) {
#ifndef __linux__
  (void)dirfd; (void)wait_ms; (void)out;
  return ENOTSUP;
#else
  if (dirfd < 0 || !out || wait_ms > RE_STATE_LOCK_WAIT_MAX_MS) return EINVAL;
  *out = NULL;
  struct stat root;
  if (fstat(dirfd, &root) < 0) return errno;
  if (!S_ISDIR(root.st_mode) || root.st_uid != geteuid() || (root.st_mode & 0077) != 0) return EPERM;

  int fd = openat(dirfd, RE_STATE_LOCK_NAME,
      O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0600);
  if (fd < 0) return errno;
  struct stat st;
  if (fstat(fd, &st) < 0) { int e = errno; close(fd); return e; }
  if (!S_ISREG(st.st_mode) || st.st_uid != geteuid() ||
      (st.st_mode & 0077) != 0 || st.st_nlink != 1) { close(fd); return EPERM; }

  const uint64_t start = (uint64_t)time(NULL);
  (void)start;
  struct timespec deadline;
  if (clock_gettime(CLOCK_MONOTONIC, &deadline) < 0) { int e = errno; close(fd); return e; }
  deadline.tv_sec += (time_t)(wait_ms / 1000U);
  deadline.tv_nsec += (long)(wait_ms % 1000U) * 1000000L;
  if (deadline.tv_nsec >= 1000000000L) { deadline.tv_sec++; deadline.tv_nsec -= 1000000000L; }

  for (;;) {
    if (flock(fd, LOCK_EX | LOCK_NB) == 0) break;
    if (errno != EWOULDBLOCK && errno != EAGAIN && errno != EINTR) { int e = errno; close(fd); return e; }
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) < 0) { int e = errno; close(fd); return e; }
    if (now.tv_sec > deadline.tv_sec ||
        (now.tv_sec == deadline.tv_sec && now.tv_nsec >= deadline.tv_nsec)) {
      close(fd); return ETIMEDOUT;
    }
    struct timespec pause = { .tv_sec = 0, .tv_nsec = 5000000L };
    while (nanosleep(&pause, &pause) < 0 && errno == EINTR) {}
  }

  int rc = re_lock_identity(dirfd, fd, st.st_dev, st.st_ino);
  if (rc) { (void)flock(fd, LOCK_UN); close(fd); return rc; }

  uint64_t generation = 0;
  rc = re_read_generation(fd, &generation);
  if (rc || generation == UINT64_MAX) {
    (void)flock(fd, LOCK_UN); close(fd);
    return rc ? rc : EOVERFLOW;
  }
  generation++;
  rc = re_write_generation(fd, generation);
  if (!rc && fsync(dirfd) < 0) rc = errno;
  if (!rc) rc = re_lock_identity(dirfd, fd, st.st_dev, st.st_ino);
  if (rc) { (void)flock(fd, LOCK_UN); close(fd); return rc; }

  re_state_lock *lock = calloc(1, sizeof(*lock));
  if (!lock) { (void)flock(fd, LOCK_UN); close(fd); return ENOMEM; }
  lock->dirfd = dup(dirfd);
  if (lock->dirfd < 0) { int e = errno; free(lock); (void)flock(fd, LOCK_UN); close(fd); return e; }
  lock->fd = fd;
  lock->device = st.st_dev;
  lock->inode = st.st_ino;
  lock->generation = generation;
  rc = re_fill_token(lock->token);
  if (rc) { close(lock->dirfd); (void)flock(fd, LOCK_UN); close(fd); free(lock); return rc; }
  *out = lock;
  return 0;
#endif
}

int re_state_lock_validate(re_state_lock *lock, uint64_t *generation) {
  if (!lock || lock->fd < 0 || lock->dirfd < 0) return EINVAL;
  int rc = re_lock_identity(lock->dirfd, lock->fd, lock->device, lock->inode);
  if (rc) return rc;
  if (generation) *generation = lock->generation;
  return 0;
}

int re_state_lock_release(re_state_lock *lock) {
  if (!lock) return EINVAL;
  int rc = re_lock_identity(lock->dirfd, lock->fd, lock->device, lock->inode);
  int unlock_rc = flock(lock->fd, LOCK_UN) < 0 ? errno : 0;
  int close_rc = close(lock->fd) < 0 ? errno : 0;
  int dir_rc = close(lock->dirfd) < 0 ? errno : 0;
  memset(lock->token, 0, sizeof(lock->token));
  free(lock);
  if (rc) return rc;
  if (unlock_rc) return unlock_rc;
  if (close_rc) return close_rc;
  return dir_rc;
}
