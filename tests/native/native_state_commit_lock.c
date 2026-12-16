#define _GNU_SOURCE
#include "native_state_commit_lock.h"
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define RE_STATE_LOCK_NAME ".recursive-earth-state-commit.lock"
#define RE_STATE_LOCK_WAIT_MAX_MS 30000U
#define RE_SLOT_BYTES 16U
#define RE_LEDGER_BYTES (2U * RE_SLOT_BYTES)

struct re_state_lock {
  int dirfd;
  int fd;
  dev_t device;
  ino_t inode;
  uint64_t generation;
};

static uint32_t re_crc32(const unsigned char *p, size_t n) {
  uint32_t crc = 0xffffffffU;
  for (size_t i = 0; i < n; ++i) {
    crc ^= p[i];
    for (unsigned bit = 0; bit < 8; ++bit)
      crc = (crc >> 1) ^ (0xedb88320U & (uint32_t)-(int32_t)(crc & 1U));
  }
  return ~crc;
}
static uint64_t re_get_u64(const unsigned char *p) {
  uint64_t value = 0;
  for (size_t i = 0; i < 8; ++i) value = (value << 8) | p[i];
  return value;
}
static void re_put_u64(unsigned char *p, uint64_t value) {
  for (int i = 7; i >= 0; --i) { p[i] = (unsigned char)(value & 0xffU); value >>= 8; }
}
static void re_put_u32(unsigned char *p, uint32_t value) {
  p[0]=(unsigned char)(value>>24); p[1]=(unsigned char)(value>>16);
  p[2]=(unsigned char)(value>>8); p[3]=(unsigned char)value;
}
static uint32_t re_get_u32(const unsigned char *p) {
  return ((uint32_t)p[0]<<24)|((uint32_t)p[1]<<16)|((uint32_t)p[2]<<8)|(uint32_t)p[3];
}
static int re_slot_valid(const unsigned char *slot, uint64_t *generation) {
  if (memcmp(slot, "RELG", 4) != 0 || re_get_u32(slot + 12) != re_crc32(slot, 12)) return 0;
  *generation = re_get_u64(slot + 4);
  return *generation != 0;
}
static int re_read_generation(int fd, uint64_t *generation) {
  struct stat st;
  if (fstat(fd, &st) < 0) return errno;
  if (st.st_size == 0) { *generation = 0; return 0; }
  if (st.st_size != (off_t)RE_LEDGER_BYTES) return EBADMSG;
  unsigned char bytes[RE_LEDGER_BYTES];
  size_t offset = 0;
  while (offset < sizeof(bytes)) {
    ssize_t n = pread(fd, bytes + offset, sizeof(bytes) - offset, (off_t)offset);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) return errno;
    if (n == 0) return EBADMSG;
    offset += (size_t)n;
  }
  uint64_t a=0,b=0;
  int va=re_slot_valid(bytes,&a), vb=re_slot_valid(bytes+RE_SLOT_BYTES,&b);
  if (!va && !vb) return EBADMSG;
  if (va && vb) {
    /* Two valid alternating slots must represent consecutive acquisitions. */
    if (a == b || (a > b ? a - b : b - a) != 1U) return EBADMSG;
  }
  *generation = va && vb ? (a > b ? a : b) : (va ? a : b);
  return 0;
}
static int re_write_generation(int fd, uint64_t generation) {
  unsigned char slot[RE_SLOT_BYTES] = {'R','E','L','G'};
  re_put_u64(slot + 4, generation);
  re_put_u32(slot + 12, re_crc32(slot, 12));
  off_t offset = (off_t)((generation & 1U) ? RE_SLOT_BYTES : 0U);
  size_t written = 0;
  while (written < sizeof(slot)) {
    ssize_t n = pwrite(fd, slot + written, sizeof(slot) - written, offset + (off_t)written);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) return errno;
    if (n == 0) return EIO;
    written += (size_t)n;
  }
  if (ftruncate(fd, (off_t)RE_LEDGER_BYTES) < 0) return errno;
  return fsync(fd) < 0 ? errno : 0;
}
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

/* Linux/local-filesystem prototype. The trusted directory fd is supplied by caller. */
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
  if (fstat(fd, &st) < 0) { int e=errno; close(fd); return e; }
  if (!S_ISREG(st.st_mode) || st.st_uid != geteuid() ||
      (st.st_mode & 0077) != 0 || st.st_nlink != 1) { close(fd); return EPERM; }

  struct timespec deadline;
  if (clock_gettime(CLOCK_MONOTONIC, &deadline) < 0) { int e=errno; close(fd); return e; }
  deadline.tv_sec += (time_t)(wait_ms / 1000U);
  deadline.tv_nsec += (long)(wait_ms % 1000U) * 1000000L;
  if (deadline.tv_nsec >= 1000000000L) { deadline.tv_sec++; deadline.tv_nsec-=1000000000L; }
  for (;;) {
    if (flock(fd, LOCK_EX | LOCK_NB) == 0) break;
    if (errno != EWOULDBLOCK && errno != EAGAIN && errno != EINTR) { int e=errno; close(fd); return e; }
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) < 0) { int e=errno; close(fd); return e; }
    if (now.tv_sec > deadline.tv_sec ||
        (now.tv_sec == deadline.tv_sec && now.tv_nsec >= deadline.tv_nsec)) {
      close(fd); return ETIMEDOUT;
    }
    struct timespec pause={.tv_sec=0,.tv_nsec=5000000L};
    while (nanosleep(&pause,&pause)<0 && errno==EINTR) {}
  }

  int rc=re_lock_identity(dirfd,fd,st.st_dev,st.st_ino);
  if (rc) { (void)flock(fd,LOCK_UN); close(fd); return rc; }
  uint64_t generation=0;
  rc=re_read_generation(fd,&generation);
  if (rc || generation==UINT64_MAX) {
    (void)flock(fd,LOCK_UN); close(fd); return rc ? rc : EOVERFLOW;
  }
  generation++;
  rc=re_write_generation(fd,generation);
  if (!rc && fsync(dirfd)<0) rc=errno;
  if (!rc) rc=re_lock_identity(dirfd,fd,st.st_dev,st.st_ino);
  if (rc) { (void)flock(fd,LOCK_UN); close(fd); return rc; }

  re_state_lock *lock=calloc(1,sizeof(*lock));
  if (!lock) { (void)flock(fd,LOCK_UN); close(fd); return ENOMEM; }
  lock->dirfd=fcntl(dirfd,F_DUPFD_CLOEXEC,0);
  if (lock->dirfd<0) { int e=errno; free(lock); (void)flock(fd,LOCK_UN); close(fd); return e; }
  lock->fd=fd; lock->device=st.st_dev; lock->inode=st.st_ino; lock->generation=generation;
  *out=lock;
  return 0;
#endif
}
int re_state_lock_validate(re_state_lock *lock, uint64_t *generation) {
  if (!lock || lock->fd<0 || lock->dirfd<0) return EINVAL;
  int rc=re_lock_identity(lock->dirfd,lock->fd,lock->device,lock->inode);
  if (rc) return rc;
  if (generation) *generation=lock->generation;
  return 0;
}
int re_state_lock_release(re_state_lock *lock) {
  if (!lock) return EINVAL;
  int rc=re_lock_identity(lock->dirfd,lock->fd,lock->device,lock->inode);
  int unlock_rc=flock(lock->fd,LOCK_UN)<0?errno:0;
  int close_rc=close(lock->fd)<0?errno:0;
  int dir_rc=close(lock->dirfd)<0?errno:0;
  free(lock);
  if (rc) return rc;
  if (unlock_rc) return unlock_rc;
  if (close_rc) return close_rc;
  return dir_rc;
}
