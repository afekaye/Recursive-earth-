#define _GNU_SOURCE
#include "native_state_commit_lock.h"
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static int open_root(const char *path) {
  return open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
}

static int run_probe(const char *path) {
  int dirfd = open_root(path);
  if (dirfd < 0) { perror("open_root"); return 2; }
  re_state_lock *lock = NULL;
  int rc = re_state_lock_acquire(dirfd, 250, &lock);
  if (rc != 0) {
    fprintf(stderr, "LOCK_PROBE_BLOCKED:%s:%d\n", strerror(rc), rc);
    close(dirfd);
    return 1;
  }
  uint64_t epoch = 0;
  rc = re_state_lock_validate(lock, &epoch);
  if (rc == 0) rc = re_state_lock_release(lock);
  close(dirfd);
  if (rc != 0) {
    fprintf(stderr, "LOCK_PROBE_INVALID:%s:%d\n", strerror(rc), rc);
    return 3;
  }
  printf("LOCK_PROBE_PASS fencing_epoch=%llu\n", (unsigned long long)epoch);
  return 0;
}

/*
 * systemd cgroup test target only. The parent and a grandchild inherit the
 * actual native lock open-file-description. The grandchild ignores SIGTERM.
 * systemd KillMode=control-group must kill it during stop escalation.
 */
static int run_holder(const char *path) {
  int dirfd = open_root(path);
  if (dirfd < 0) { perror("open_root"); return 2; }
  re_state_lock *lock = NULL;
  int rc = re_state_lock_acquire(dirfd, 1000, &lock);
  if (rc != 0) {
    fprintf(stderr, "LOCK_HOLDER_ACQUIRE_FAILED:%s:%d\n", strerror(rc), rc);
    close(dirfd);
    return 3;
  }

  pid_t child = fork();
  if (child < 0) { perror("fork child"); return 4; }
  if (child == 0) {
    pid_t grandchild = fork();
    if (grandchild < 0) _exit(5);
    if (grandchild == 0) {
      struct sigaction ignore_term;
      memset(&ignore_term, 0, sizeof(ignore_term));
      ignore_term.sa_handler = SIG_IGN;
      sigemptyset(&ignore_term.sa_mask);
      if (sigaction(SIGTERM, &ignore_term, NULL) < 0) _exit(6);
      printf("LOCK_GRANDCHILD_READY pid=%ld\n", (long)getpid());
      fflush(stdout);
      for (;;) pause();
    }
    _exit(0);
  }

  int child_status = 0;
  if (waitpid(child, &child_status, 0) != child ||
      !WIFEXITED(child_status) || WEXITSTATUS(child_status) != 0) {
    fprintf(stderr, "LOCK_HOLDER_CHILD_FAILED\n");
    return 7;
  }
  printf("LOCK_HOLDER_READY pid=%ld\n", (long)getpid());
  fflush(stdout);
  for (;;) pause();
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: %s hold|probe <private-lock-directory>\n", argv[0]);
    return 64;
  }
  if (strcmp(argv[1], "hold") == 0) return run_holder(argv[2]);
  if (strcmp(argv[1], "probe") == 0) return run_probe(argv[2]);
  fprintf(stderr, "unknown_mode\n");
  return 64;
}
