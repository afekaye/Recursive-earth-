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



struct inherited_lock_notice { pid_t holder; char stage; };

static void run_fork_inherited_descriptor_case(const char *root, int graceful_release) {
  int notice[2], control[2];
  assert(pipe(notice)==0 && pipe(control)==0);
  pid_t owner=fork(); assert(owner>=0);
  if(owner==0) {
    close(notice[0]); close(control[1]);
    int owner_dir=open_root(root); if(owner_dir<0)_exit(40);
    re_state_lock *owner_lock=NULL;
    if(re_state_lock_acquire(owner_dir,1000,&owner_lock)!=0)_exit(41);
    pid_t holder=fork(); if(holder<0)_exit(42);
    if(holder==0) {
      close(notice[1]);
      char command;
      ssize_t n;
      do { n=read(control[0],&command,1); } while(n<0 && errno==EINTR);
      _exit(n==0 || (n==1 && command=='X') ? 0 : 43);
    }
    close(control[0]);
    struct inherited_lock_notice message={.holder=holder,.stage=graceful_release?'G':'A'};
    if(graceful_release && re_state_lock_release(owner_lock)!=0)_exit(44);
    if(write(notice[1],&message,sizeof(message))!=(ssize_t)sizeof(message))_exit(45);
    close(notice[1]);
    if(graceful_release)_exit(0);
    for(;;) pause_ms(1000);
  }

  close(notice[1]); close(control[0]);
  struct inherited_lock_notice message={0};
  ssize_t received;
  do { received=read(notice[0],&message,sizeof(message)); } while(received<0 && errno==EINTR);
  assert(received==(ssize_t)sizeof(message));
  assert(message.holder>0);
  if(graceful_release) {
    int status=0;
    assert(waitpid(owner,&status,0)==owner && WIFEXITED(status) && WEXITSTATUS(status)==0);
  } else {
    assert(kill(owner,SIGKILL)==0);
    int status=0;
    assert(waitpid(owner,&status,0)==owner && WIFSIGNALED(status) && WTERMSIG(status)==SIGKILL);
  }
  assert(kill(message.holder,0)==0); /* Holder is still alive with the inherited lock descriptor. */

  int contender_dir=open_root(root); assert(contender_dir>=0);
  re_state_lock *contender=NULL;
  if(graceful_release) {
    /* Explicit LOCK_UN by the parent must release flock despite the live forked holder. */
    assert(re_state_lock_acquire(contender_dir,1000,&contender)==0);
    assert(re_state_lock_release(contender)==0);
  } else {
    /* Abrupt parent death does not unlock while the forked child retains the inherited open-file-description. */
    assert(re_state_lock_acquire(contender_dir,80,&contender)==ETIMEDOUT && contender==NULL);
  }

  assert(write(control[1],"X",1)==1);
  close(control[1]);
  if(!graceful_release) {
    /* The contender must acquire after the holder exits and closes its inherited descriptors. */
    assert(re_state_lock_acquire(contender_dir,3000,&contender)==0);
    assert(re_state_lock_release(contender)==0);
  }
  close(contender_dir);
  close(notice[0]);
}

static void test_fork_inherited_descriptor_lifecycle(const char *root) {
  run_fork_inherited_descriptor_case(root,0);
  run_fork_inherited_descriptor_case(root,1);
}

static void test_directory_capability_is_close_on_exec(const char *root) {
  int dir=open_root(root); assert(dir>=0);
  re_state_lock *lock=NULL;
  assert(re_state_lock_acquire(dir,1000,&lock)==0);
  pid_t child=fork(); assert(child>=0);
  if(child==0) {
    execl("/proc/self/exe","native_state_commit_lock_test",
          "--assert-no-root-fd",root,(char *)NULL);
    _exit(127);
  }
  int status=0;
  assert(waitpid(child,&status,0)==child);
  assert(WIFEXITED(status) && WEXITSTATUS(status)==0);
  assert(re_state_lock_release(lock)==0);
  assert(unlinkat(dir,LOCK_NAME,0)==0);
  close(dir);
}
static int assert_no_inherited_root_fd(const char *root) {
  struct stat expected, candidate;
  if(stat(root,&expected)<0) return 2;
  for(int fd=3;fd<4096;fd++) {
    if(fstat(fd,&candidate)==0 && candidate.st_dev==expected.st_dev &&
       candidate.st_ino==expected.st_ino) return 1;
  }
  return 0;
}

int main(int argc,char **argv) {
  if(argc==3 && strcmp(argv[1],"--assert-no-root-fd")==0)
    return assert_no_inherited_root_fd(argv[2]);
  char root[]="/tmp/re-state-lock-XXXXXX";
  assert(mkdtemp(root)!=NULL);
  test_generation_and_timeout(root);
  test_fork_inherited_descriptor_lifecycle(root);\n  test_directory_capability_is_close_on_exec(root);
  test_symlink_rejected(root);
  test_non_adjacent_valid_generation_slots_fail_closed(root);
  test_corrupt_generation_fails_closed(root);
  test_lock_inode_substitution_fails_closed(root);
  test_independent_process_serialization_and_kernel_release(root);
  int cleanup_dir=open_root(root); assert(cleanup_dir>=0);
  assert(unlinkat(cleanup_dir,LOCK_NAME,0)==0); close(cleanup_dir);
  assert(rmdir(root)==0);
  puts("PASS: isolated stable-inode lock, fencing generation, contention, symlink rejection, inode substitution, process serialization and kernel crash release");
  return 0;
}
