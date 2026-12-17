#define _GNU_SOURCE
#include "native_state_commit_lock.h"
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <stdarg.h>

/* Linker-wrapped, one-shot failures exercise the actual lock implementation. */
enum fault_op { F_NONE, F_FSTAT, F_FSTATAT, F_PREAD, F_PWRITE, F_FTRUNCATE,
                F_FSYNC, F_FLOCK_EX, F_FLOCK_UN, F_FCNTL_DUP, F_CALLOC, F_CLOSE };
static enum fault_op armed = F_NONE;
static unsigned skip_calls = 0;
static int fault_errno = EIO;
static unsigned pread_wrap_hits = 0, pread64_wrap_hits = 0, pread_chk_wrap_hits = 0;
static unsigned pwrite_wrap_hits = 0, pwrite64_wrap_hits = 0;

static int inject(enum fault_op op) {
  if (armed != op) return 0;
  if (skip_calls) { skip_calls--; return 0; }
  armed = F_NONE;
  errno = fault_errno;
  return 1;
}
static void arm(enum fault_op op, unsigned skip, int error) {
  armed = op; skip_calls = skip; fault_errno = error;
}

int __real_fstat(int, struct stat *);
int __wrap_fstat(int fd, struct stat *st) {
  if (inject(F_FSTAT)) return -1;
  return __real_fstat(fd, st);
}
int __real_fstatat(int, const char *, struct stat *, int);
int __wrap_fstatat(int fd, const char *path, struct stat *st, int flags) {
  if (inject(F_FSTATAT)) return -1;
  return __real_fstatat(fd, path, st, flags);
}
ssize_t __real___pread_chk(int, void *, size_t, off_t, size_t);
ssize_t __wrap___pread_chk(int fd, void *buf, size_t n, off_t off, size_t buflen) {
  pread_chk_wrap_hits++;
  if (inject(F_PREAD)) return -1;
  return __real___pread_chk(fd, buf, n, off, buflen);
}
ssize_t __real_pread(int, void *, size_t, off_t);
ssize_t __wrap_pread(int fd, void *buf, size_t n, off_t off) {
  pread_wrap_hits++;
  if (inject(F_PREAD)) return -1;
  return __real_pread(fd, buf, n, off);
}
/* Some 64-bit libc/toolchain combinations redirect large-file calls to
   pread64/pwrite64; wrap both symbol spellings so fault injection cannot
   silently miss the implementation's actual syscall entry point. */
ssize_t __real_pread64(int, void *, size_t, off64_t);
ssize_t __wrap_pread64(int fd, void *buf, size_t n, off64_t off) {
  pread64_wrap_hits++;
  if (inject(F_PREAD)) return -1;
  return __real_pread64(fd, buf, n, off);
}
ssize_t __real_pwrite(int, const void *, size_t, off_t);
ssize_t __wrap_pwrite(int fd, const void *buf, size_t n, off_t off) {
  pwrite_wrap_hits++;
  if (inject(F_PWRITE)) return -1;
  return __real_pwrite(fd, buf, n, off);
}
ssize_t __real_pwrite64(int, const void *, size_t, off64_t);
ssize_t __wrap_pwrite64(int fd, const void *buf, size_t n, off64_t off) {
  pwrite64_wrap_hits++;
  if (inject(F_PWRITE)) return -1;
  return __real_pwrite64(fd, buf, n, off);
}
int __real_ftruncate(int, off_t);
int __wrap_ftruncate(int fd, off_t length) {
  if (inject(F_FTRUNCATE)) return -1;
  return __real_ftruncate(fd, length);
}
int __real_fsync(int);
int __wrap_fsync(int fd) {
  if (inject(F_FSYNC)) return -1;
  return __real_fsync(fd);
}
int __real_flock(int, int);
int __wrap_flock(int fd, int operation) {
  if ((operation & LOCK_EX) != 0 && inject(F_FLOCK_EX)) return -1;
  if (operation == LOCK_UN && inject(F_FLOCK_UN)) return -1;
  return __real_flock(fd, operation);
}
int __real_fcntl(int, int, ...);
int __wrap_fcntl(int fd, int command, ...) {
  if (command == F_DUPFD_CLOEXEC && inject(F_FCNTL_DUP)) return -1;
  if (command == F_DUPFD_CLOEXEC) {
    va_list ap; va_start(ap, command); int arg=va_arg(ap,int); va_end(ap);
    return __real_fcntl(fd, command, arg);
  }
  return __real_fcntl(fd, command);
}
void *__real_calloc(size_t, size_t);
void *__wrap_calloc(size_t n, size_t size) {
  if (inject(F_CALLOC)) return NULL;
  return __real_calloc(n, size);
}
int __real_close(int);
int __wrap_close(int fd) {
  if (inject(F_CLOSE)) { (void)__real_close(fd); return -1; }
  return __real_close(fd);
}

static int root_open(const char *p) { return open(p,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW); }
static void prime(int dirfd) {
  re_state_lock *lock=NULL;
  assert(re_state_lock_acquire(dirfd,1000,&lock)==0);
  assert(re_state_lock_release(lock)==0);
}
static void assert_acquire_fails(int dirfd, enum fault_op op, unsigned skip, int error, int expected) {
  re_state_lock *lock=(re_state_lock *)(uintptr_t)1;
  arm(op,skip,error);
  int rc=re_state_lock_acquire(dirfd,1000,&lock);
  if (rc!=expected) { fprintf(stderr,"fault mismatch op=%d skip=%u got=%d expected=%d pread=%u pread64=%u pread_chk=%u pwrite=%u pwrite64=%u\\n",(int)op,skip,rc,expected,pread_wrap_hits,pread64_wrap_hits,pread_chk_wrap_hits,pwrite_wrap_hits,pwrite64_wrap_hits); abort(); }
  assert(lock==NULL);
  assert(armed==F_NONE);
  re_state_lock *after=NULL;
  assert(re_state_lock_acquire(dirfd,1000,&after)==0);
  assert(re_state_lock_release(after)==0);
}
static void run_case(enum fault_op op,unsigned skip,int error,int expected) {
  char path[]="/tmp/re-state-lock-fault-XXXXXX";
  assert(mkdtemp(path)!=NULL);
  int dir=root_open(path); assert(dir>=0);
  prime(dir); /* Ensure read-generation path is exercised. */
  assert_acquire_fails(dir,op,skip,error,expected);
  close(dir);
  char lockpath[256]; snprintf(lockpath,sizeof(lockpath),"%s/.state-commit.lock",path);
  assert(unlink(lockpath)==0);
  assert(rmdir(path)==0);
}
static void test_partial_and_interrupted_io(void) {
  char path[]="/tmp/re-state-lock-io-XXXXXX";
  assert(mkdtemp(path)!=NULL);
  int dir=root_open(path); assert(dir>=0);
  prime(dir);
  /* A one-shot EINTR is retried; acquisition must still succeed. */
  re_state_lock *lock=NULL;
  arm(F_PWRITE,0,EINTR);
  assert(re_state_lock_acquire(dir,1000,&lock)==0);
  assert(armed==F_NONE);
  assert(re_state_lock_release(lock)==0);
  close(dir);
  char lockpath[256]; snprintf(lockpath,sizeof(lockpath),"%s/.state-commit.lock",path);
  assert(unlink(lockpath)==0); assert(rmdir(path)==0);
}
static void test_release_failures(void) {
  char path[]="/tmp/re-state-lock-release-XXXXXX";
  assert(mkdtemp(path)!=NULL);
  int dir=root_open(path); assert(dir>=0);
  re_state_lock *lock=NULL;
  assert(re_state_lock_acquire(dir,1000,&lock)==0);
  arm(F_FLOCK_UN,0,EIO);
  assert(re_state_lock_release(lock)==EIO);
  assert(armed==F_NONE);
  assert(re_state_lock_acquire(dir,1000,&lock)==0);
  arm(F_CLOSE,0,EIO);
  assert(re_state_lock_release(lock)==EIO);
  assert(armed==F_NONE);
  close(dir);
  char lockpath[256]; snprintf(lockpath,sizeof(lockpath),"%s/.state-commit.lock",path);
  assert(unlink(lockpath)==0); assert(rmdir(path)==0);
}
static void test_ambiguous_fencing_fsync_never_returns_capability(void) {
  char path[]="/tmp/re-state-lock-fsync-XXXXXX";
  assert(mkdtemp(path)!=NULL);
  int dir=root_open(path); assert(dir>=0);
  re_state_lock *lock=NULL;
  /* The slot pwrite/ftruncate may have reached cache, but fsync failure means
     acquire must not return a usable capability. A subsequent acquisition
     rereads the ledger and advances from whichever valid slot is observable. */
  arm(F_FSYNC,0,EIO);
  assert(re_state_lock_acquire(dir,1000,&lock)==EIO);
  assert(lock==NULL && armed==F_NONE);
  assert(re_state_lock_acquire(dir,1000,&lock)==0);
  uint64_t epoch=0;
  assert(re_state_lock_validate(lock,&epoch)==0 && epoch>=1);
  assert(re_state_lock_release(lock)==0);
  close(dir);
  char lockpath[256]; snprintf(lockpath,sizeof(lockpath),"%s/.state-commit.lock",path);
  assert(unlink(lockpath)==0); assert(rmdir(path)==0);
}
int main(void) {
  run_case(F_FSTAT,0,EIO,EIO);
  run_case(F_FSTATAT,0,EIO,EIO);
  run_case(F_FSTATAT,1,EIO,EIO); /* Post-fencing identity revalidation. */
  run_case(F_PREAD,0,EIO,EIO);
  run_case(F_PWRITE,0,ENOSPC,ENOSPC);
  run_case(F_FTRUNCATE,0,EIO,EIO);
  run_case(F_FSYNC,0,EIO,EIO);   /* Fencing-slot fsync. */
  run_case(F_FSYNC,1,EIO,EIO);   /* Directory fsync after slot flush. */
  run_case(F_FLOCK_EX,0,EIO,EIO);
  run_case(F_FCNTL_DUP,0,EMFILE,EMFILE);
  run_case(F_CALLOC,0,ENOMEM,ENOMEM);
  test_partial_and_interrupted_io();
  test_ambiguous_fencing_fsync_never_returns_capability();
  test_release_failures();
  puts("PASS: native stable-inode lock syscall faults, fail-closed acquisition, ambiguous fencing fsync and release cleanup");
  return 0;
}
