#define _GNU_SOURCE
#include "native_state_commit_lock.h"
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <sys/prctl.h>
#include <sys/file.h>
#include <dirent.h>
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


/*
 * The lock owner forks a child while holding the lock, then dies abruptly.
 * The child deliberately keeps the inherited lock descriptor open. A fresh
 * contender must time out until that child exits and the kernel closes its
 * final descriptor. This is distinct from the explicit LOCK_UN path above.
 */
static void test_parent_death_child_retains_inherited_lock(const char *root) {
  int was_subreaper=0;
  assert(prctl(PR_GET_CHILD_SUBREAPER,&was_subreaper)==0);
  assert(prctl(PR_SET_CHILD_SUBREAPER,1)==0);
  int dir=open_root(root); assert(dir>=0);
  int ready_pipe[2], release_pipe[2], probe_pipe[2];
  assert(pipe(ready_pipe)==0 && pipe(release_pipe)==0 && pipe(probe_pipe)==0);

  pid_t owner=fork(); assert(owner>=0);
  if(owner==0) {
    close(ready_pipe[0]); close(release_pipe[1]);
    close(probe_pipe[0]);
    re_state_lock *owner_lock=NULL;
    if(re_state_lock_acquire(dir,1000,&owner_lock)!=0)_exit(40);
    pid_t inherited_child=fork();
    if(inherited_child<0)_exit(41);
    if(inherited_child==0) {
      /* These pipe read ends were closed before lock acquisition. Their fd
         numbers may have been reused by the lock descriptor; do not close
         them again in the post-acquire child. */
      pid_t self=getpid();
      if(write(ready_pipe[1],&self,sizeof(self))!=(ssize_t)sizeof(self))_exit(42);
      char command=0;
      ssize_t n;
      do { n=read(release_pipe[0],&command,1); } while(n<0 && errno==EINTR);
      if(n!=1 || command!='P')_exit(43);
      int probe=openat(dir,LOCK_NAME,O_RDWR|O_CLOEXEC|O_NOFOLLOW);
      if(probe<0)_exit(44);
      struct stat probe_st;
      if(fstat(probe,&probe_st)<0)_exit(45);
      int inherited_matches=0;
      DIR *fds=opendir("/proc/self/fd");
      if(!fds)_exit(46);
      struct dirent *entry;
      while((entry=readdir(fds))!=NULL) {
        char *end=NULL;
        long candidate=strtol(entry->d_name,&end,10);
        if(!end || *end!='\0' || candidate<0 || candidate>INT_MAX)continue;
        struct stat candidate_st;
        if(fstat((int)candidate,&candidate_st)==0 &&
           candidate_st.st_dev==probe_st.st_dev &&
           candidate_st.st_ino==probe_st.st_ino)inherited_matches++;
      }
      closedir(fds);
      int probe_rc=flock(probe,LOCK_EX|LOCK_NB)==0 ? 0 : errno;
      if(probe_rc==0) (void)flock(probe,LOCK_UN);
      close(probe);
      int probe_result[2]={probe_rc,inherited_matches};
      if(write(probe_pipe[1],probe_result,sizeof(probe_result))!=(ssize_t)sizeof(probe_result))_exit(47);
      do { n=read(release_pipe[0],&command,1); } while(n<0 && errno==EINTR);
      if(n!=1 || command!='X')_exit(46);
      _exit(0);
    }
    close(ready_pipe[1]); close(release_pipe[0]); close(probe_pipe[1]);
    int status=0;
    if(waitpid(inherited_child,&status,0)!=inherited_child)_exit(47);
    _exit(48);
  }

  close(ready_pipe[1]); close(release_pipe[0]); close(probe_pipe[1]);
  struct pollfd ready={.fd=ready_pipe[0],.events=POLLIN};
  assert(poll(&ready,1,3000)==1);
  pid_t inherited_child=0;
  assert(read(ready_pipe[0],&inherited_child,sizeof(inherited_child))==(ssize_t)sizeof(inherited_child));
  assert(inherited_child>0);
  assert(kill(owner,SIGKILL)==0);
  int owner_status=0;
  assert(waitpid(owner,&owner_status,0)==owner);
  assert(WIFSIGNALED(owner_status) && WTERMSIG(owner_status)==SIGKILL);
  assert(kill(inherited_child,0)==0);

  /* Ask the surviving child to probe with a fresh open file description. */
  assert(write(release_pipe[1],"P",1)==1);
  int probe_result[2]={-1,-1};
  assert(read(probe_pipe[0],probe_result,sizeof(probe_result))==(ssize_t)sizeof(probe_result));
  int probe_rc=probe_result[0], inherited_matches=probe_result[1];
  if (probe_rc!=EWOULDBLOCK && probe_rc!=EAGAIN) {
    fprintf(stderr,"child fresh-open flock rc=%d (%s), matching lock-file descriptors=%d\\n",
            probe_rc, probe_rc ? strerror(probe_rc) : "acquired", inherited_matches);
  }
  assert(probe_rc==EWOULDBLOCK || probe_rc==EAGAIN);

  re_state_lock *contender=NULL;
  int acquire_rc=re_state_lock_acquire(dir,100,&contender);
  if (acquire_rc != ETIMEDOUT || contender != NULL) {
    fprintf(stderr, "inherited-lock contention: rc=%d (%s), contender=%p, child_alive=%d, child_probe_rc=%d (%s)\\n",
            acquire_rc, strerror(acquire_rc), (void *)contender,
            kill(inherited_child,0)==0, probe_rc, strerror(probe_rc));
    if (contender) (void)re_state_lock_release(contender);
  }
  assert(acquire_rc==ETIMEDOUT && contender==NULL);

  assert(write(release_pipe[1],"X",1)==1);
  close(release_pipe[1]); close(probe_pipe[0]); close(ready_pipe[0]);
  int child_status=0;
  assert(waitpid(inherited_child,&child_status,0)==inherited_child);
  assert(WIFEXITED(child_status) && WEXITSTATUS(child_status)==0);
  assert(re_state_lock_acquire(dir,2000,&contender)==0);
  assert(re_state_lock_release(contender)==0);
  close(dir);
  assert(prctl(PR_SET_CHILD_SUBREAPER,was_subreaper)==0);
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
  test_directory_capability_is_close_on_exec(root);
  test_symlink_rejected(root);
  test_non_adjacent_valid_generation_slots_fail_closed(root);
  test_corrupt_generation_fails_closed(root);
  test_lock_inode_substitution_fails_closed(root);
  test_independent_process_serialization_and_kernel_release(root);
  test_parent_death_child_retains_inherited_lock(root);
  int cleanup_dir=open_root(root); assert(cleanup_dir>=0);
  assert(unlinkat(cleanup_dir,LOCK_NAME,0)==0); close(cleanup_dir);
  assert(rmdir(root)==0);
  puts("PASS: isolated stable-inode lock, fencing generation, contention, symlink rejection, inode substitution, process serialization and kernel crash release");
  return 0;
}
