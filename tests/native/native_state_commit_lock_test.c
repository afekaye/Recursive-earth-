#define _GNU_SOURCE
#include "native_state_commit_lock.h"
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define LOCK_NAME ".recursive-earth-state-commit.lock"
static void pause_ms(long ms) { struct timespec t={.tv_sec=ms/1000,.tv_nsec=(ms%1000)*1000000L}; while(nanosleep(&t,&t)<0&&errno==EINTR){} }
static int open_root(const char *path) { return open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW); }

static uint32_t fixture_crc32(const unsigned char *p, size_t n) {
  uint32_t crc=0xffffffffU;
  for(size_t i=0;i<n;i++) {
    crc^=p[i];
    for(unsigned bit=0;bit<8;bit++)
      crc=(crc>>1)^(0xedb88320U&(uint32_t)-(int32_t)(crc&1U));
  }
  return ~crc;
}
static void fixture_put_u64(unsigned char *p,uint64_t value) {
  for(int i=7;i>=0;i--){p[i]=(unsigned char)(value&0xffU);value>>=8;}
}
static void fixture_put_u32(unsigned char *p,uint32_t value) {
  p[0]=(unsigned char)(value>>24);p[1]=(unsigned char)(value>>16);
  p[2]=(unsigned char)(value>>8);p[3]=(unsigned char)value;
}
static void fixture_slot(unsigned char *slot,uint64_t generation) {
  memcpy(slot,"RELG",4);fixture_put_u64(slot+4,generation);
  fixture_put_u32(slot+12,fixture_crc32(slot,12));
}

static int find_retained_dirfd(int original) {
  struct stat root, candidate;
  assert(fstat(original, &root) == 0);
  for (int fd = 0; fd < 256; ++fd) {
    if (fd == original) continue;
    if (fstat(fd, &candidate) == 0 &&
        candidate.st_dev == root.st_dev && candidate.st_ino == root.st_ino)
      return fd;
  }
  return -1;
}

static void test_retained_directory_fd_is_close_on_exec(const char *root) {
  int dir = open_root(root); assert(dir >= 0);
  re_state_lock *lock = NULL;
  assert(re_state_lock_acquire(dir, 1000, &lock) == 0);
  int retained = find_retained_dirfd(dir);
  assert(retained >= 0);
  pid_t child = fork(); assert(child >= 0);
  if (child == 0) {
    char fd_text[32];
    (void)snprintf(fd_text, sizeof(fd_text), "%d", retained);
    execl("/proc/self/exe", "native_state_commit_lock_test",
          "--expect-fd-closed", fd_text, (char *)NULL);
    _exit(127);
  }
  int status = 0;
  assert(waitpid(child, &status, 0) == child &&
         WIFEXITED(status) && WEXITSTATUS(status) == 0);
  assert(re_state_lock_release(lock) == 0);
  close(dir);
}

static void test_generation_and_timeout(const char *root) {
  int dir=open_root(root); assert(dir>=0);
  re_state_lock *a=NULL,*b=NULL; uint64_t generation=0;
  assert(re_state_lock_acquire(dir,1000,&a)==0);
  assert(re_state_lock_validate(a,&generation)==0 && generation==1);
  assert(re_state_lock_acquire(dir,30,&b)==ETIMEDOUT && b==NULL);
  assert(re_state_lock_release(a)==0);
  assert(re_state_lock_acquire(dir,1000,&b)==0);
  assert(re_state_lock_validate(b,&generation)==0 && generation==2);
  assert(re_state_lock_release(b)==0);
  assert(unlinkat(dir,LOCK_NAME,0)==0); /* Isolated fixture teardown only; production lock inode is never unlinked. */
  close(dir);
}

static void test_symlink_rejected(const char *root) {
  int dir=open_root(root); assert(dir>=0);
  assert(symlinkat("elsewhere",dir,LOCK_NAME)==0);
  re_state_lock *lock=NULL;
  int rc=re_state_lock_acquire(dir,50,&lock);
  assert((rc==ELOOP || rc==EMLINK) && lock==NULL);
  assert(unlinkat(dir,LOCK_NAME,0)==0);
  close(dir);
}

static void test_non_adjacent_valid_generation_slots_fail_closed(const char *root) {
  int dir=open_root(root); assert(dir>=0);
  int fd=openat(dir,LOCK_NAME,O_RDWR|O_CREAT|O_EXCL|O_CLOEXEC,0600); assert(fd>=0);
  unsigned char slots[32];fixture_slot(slots,3);fixture_slot(slots+16,9);
  ssize_t written=write(fd,slots,sizeof(slots));assert(written==(ssize_t)sizeof(slots));
  assert(fsync(fd)==0);assert(close(fd)==0);
  re_state_lock *lock=NULL;
  assert(re_state_lock_acquire(dir,100,&lock)==EBADMSG && lock==NULL);
  assert(unlinkat(dir,LOCK_NAME,0)==0);
  close(dir);
}

static void test_corrupt_generation_fails_closed(const char *root) {
  int dir=open_root(root); assert(dir>=0);
  int fd=openat(dir,LOCK_NAME,O_RDWR|O_CREAT|O_EXCL|O_CLOEXEC,0600); assert(fd>=0);
  assert(write(fd,"x",1)==1); close(fd);
  re_state_lock *lock=NULL;
  assert(re_state_lock_acquire(dir,100,&lock)==EBADMSG && lock==NULL);
  assert(unlinkat(dir,LOCK_NAME,0)==0);
  close(dir);
}

static void test_lock_inode_substitution_fails_closed(const char *root) {
  int dir=open_root(root); assert(dir>=0);
  re_state_lock *lock=NULL;
  assert(re_state_lock_acquire(dir,1000,&lock)==0);
  assert(unlinkat(dir,LOCK_NAME,0)==0);
  int replacement=openat(dir,LOCK_NAME,O_RDWR|O_CREAT|O_EXCL|O_CLOEXEC,0600); assert(replacement>=0);
  close(replacement);
  assert(re_state_lock_validate(lock,NULL)==ESTALE);
  assert(re_state_lock_release(lock)==ESTALE);
  struct stat st; assert(fstatat(dir,LOCK_NAME,&st,AT_SYMLINK_NOFOLLOW)==0 && S_ISREG(st.st_mode));
  assert(unlinkat(dir,LOCK_NAME,0)==0);
  close(dir);
}

static void test_independent_process_serialization_and_kernel_release(const char *root) {
  int dir=open_root(root); assert(dir>=0);
  re_state_lock *parent_lock=NULL;
  assert(re_state_lock_acquire(dir,1000,&parent_lock)==0);
  int pipefd[2]; assert(pipe(pipefd)==0);
  pid_t child=fork(); assert(child>=0);
  if(child==0) {
    close(pipefd[0]);
    int child_dir=open_root(root); if(child_dir<0)_exit(20);
    re_state_lock *child_lock=NULL;
    int rc=re_state_lock_acquire(child_dir,5000,&child_lock);
    if(rc!=0)_exit(21);
    if (write(pipefd[1],"L",1) != 1) _exit(23);
    pause_ms(20);
    if(re_state_lock_release(child_lock)!=0)_exit(22);
    close(child_dir); close(pipefd[1]); _exit(0);
  }
  close(pipefd[1]);
  struct pollfd p={.fd=pipefd[0],.events=POLLIN};
  assert(poll(&p,1,80)==0);
  assert(re_state_lock_release(parent_lock)==0);
  assert(poll(&p,1,3000)==1);
  char marker=0; assert(read(pipefd[0],&marker,1)==1 && marker=='L');
  close(pipefd[0]);
  int status=0; assert(waitpid(child,&status,0)==child && WIFEXITED(status) && WEXITSTATUS(status)==0);

  int crash_pipe[2]; assert(pipe(crash_pipe)==0);
  child=fork(); assert(child>=0);
  if(child==0) {
    close(crash_pipe[0]);
    int child_dir=open_root(root); if(child_dir<0)_exit(30);
    re_state_lock *child_lock=NULL;
    if(re_state_lock_acquire(child_dir,1000,&child_lock)!=0)_exit(31);
    if (write(crash_pipe[1],"A",1) != 1) _exit(32);
    for(;;) pause_ms(1000);
  }
  close(crash_pipe[1]);
  p=(struct pollfd){.fd=crash_pipe[0],.events=POLLIN};
  assert(poll(&p,1,3000)==1);
  assert(read(crash_pipe[0],&marker,1)==1 && marker=='A');
  assert(kill(child,SIGKILL)==0);
  assert(waitpid(child,&status,0)==child && WIFSIGNALED(status) && WTERMSIG(status)==SIGKILL);
  close(crash_pipe[0]);
  re_state_lock *after_crash=NULL;
  assert(re_state_lock_acquire(dir,1000,&after_crash)==0);
  assert(re_state_lock_release(after_crash)==0);
  close(dir);
}

int main(int argc, char **argv) {
  if (argc == 3 && strcmp(argv[1], "--expect-fd-closed") == 0) {
    int fd = atoi(argv[2]);
    errno = 0;
    return (fcntl(fd, F_GETFD) == -1 && errno == EBADF) ? 0 : 41;
  }
  char root[]="/tmp/re-state-lock-XXXXXX";
  assert(mkdtemp(root)!=NULL);
  test_retained_directory_fd_is_close_on_exec(root);
  test_generation_and_timeout(root);
  test_symlink_rejected(root);
  test_non_adjacent_valid_generation_slots_fail_closed(root);
  test_corrupt_generation_fails_closed(root);
  test_lock_inode_substitution_fails_closed(root);
  test_independent_process_serialization_and_kernel_release(root);
  int cleanup_dir=open_root(root); assert(cleanup_dir>=0);
  assert(unlinkat(cleanup_dir,LOCK_NAME,0)==0); close(cleanup_dir);
  assert(rmdir(root)==0);
  puts("PASS: isolated stable-inode lock, close-on-exec directory capability, fencing generation, contention, symlink rejection, inode substitution, process serialization and kernel crash release");
  return 0;
}
