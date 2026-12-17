#define _GNU_SOURCE
#include "native_state_commit_lock.h"
#include <assert.h>
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <fcntl.h>
#include <time.h>

static int open_root(const char *path) {
  return open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
}

/*
 * Test-only kernel-lifecycle probe: owner -> child -> grandchild.
 * The grandchild deliberately retains the inherited lock open-file-description
 * after both ancestors exit. A fresh writer must remain blocked until the
 * final descendant is terminated and reaped. This is not a service supervisor.
 */
int main(void) {
#ifndef __linux__
  puts("SKIP: Linux process-tree lock qualification is Linux-only");
  return 0;
#else
  int was_subreaper = 0;
  assert(prctl(PR_GET_CHILD_SUBREAPER, &was_subreaper) == 0);
  assert(prctl(PR_SET_CHILD_SUBREAPER, 1) == 0);

  char root[] = "/tmp/re-state-tree-XXXXXX";
  assert(mkdtemp(root) != NULL);
  int dirfd = open_root(root);
  assert(dirfd >= 0);

  int pid_pipe[2], release_pipe[2];
  assert(pipe(pid_pipe) == 0);
  assert(pipe(release_pipe) == 0);

  pid_t owner = fork();
  assert(owner >= 0);
  if (owner == 0) {
    close(pid_pipe[0]);
    close(release_pipe[1]);

    re_state_lock *lock = NULL;
    if (re_state_lock_acquire(dirfd, 1000, &lock) != 0) _exit(10);

    pid_t child = fork();
    if (child < 0) _exit(11);
    if (child == 0) {
      pid_t grandchild = fork();
      if (grandchild < 0) _exit(12);
      if (grandchild == 0) {
        pid_t self = getpid();
        if (write(pid_pipe[1], &self, sizeof(self)) != (ssize_t)sizeof(self))
          _exit(13);
        close(pid_pipe[1]);
        char command = 0;
        ssize_t n;
        do { n = read(release_pipe[0], &command, 1); }
        while (n < 0 && errno == EINTR);
        if (n != 1 || command != 'X') _exit(14);
        _exit(0);
      }
      _exit(0);
    }

    int child_status = 0;
    if (waitpid(child, &child_status, 0) != child ||
        !WIFEXITED(child_status) || WEXITSTATUS(child_status) != 0)
      _exit(15);
    close(pid_pipe[1]);
    close(release_pipe[0]);
    /* Abrupt owner exit intentionally skips re_state_lock_release(). */
    _exit(0);
  }

  close(pid_pipe[1]);
  close(release_pipe[0]);

  struct pollfd ready = {.fd = pid_pipe[0], .events = POLLIN};
  assert(poll(&ready, 1, 3000) == 1);
  pid_t grandchild = 0;
  assert(read(pid_pipe[0], &grandchild, sizeof(grandchild)) ==
         (ssize_t)sizeof(grandchild));
  assert(grandchild > 0);

  int owner_status = 0;
  assert(waitpid(owner, &owner_status, 0) == owner);
  assert(WIFEXITED(owner_status) && WEXITSTATUS(owner_status) == 0);
  assert(kill(grandchild, 0) == 0);

  re_state_lock *contender = NULL;
  int rc = re_state_lock_acquire(dirfd, 100, &contender);
  if (rc != ETIMEDOUT || contender != NULL) {
    fprintf(stderr, "writer unexpectedly crossed live grandchild lock: rc=%d contender=%p\n",
            rc, (void *)contender);
    if (contender) (void)re_state_lock_release(contender);
  }
  assert(rc == ETIMEDOUT && contender == NULL);

  /* Simulate the supervisor's final containment action on the stuck child. */
  assert(kill(grandchild, SIGKILL) == 0);
  int grandchild_status = 0;
  assert(waitpid(grandchild, &grandchild_status, 0) == grandchild);
  assert(WIFSIGNALED(grandchild_status) &&
         WTERMSIG(grandchild_status) == SIGKILL);

  assert(re_state_lock_acquire(dirfd, 2000, &contender) == 0);
  assert(re_state_lock_release(contender) == 0);

  close(pid_pipe[0]);
  close(release_pipe[1]);
  assert(unlinkat(dirfd, ".state-commit.lock", 0) == 0);
  close(dirfd);
  assert(rmdir(root) == 0);
  assert(prctl(PR_SET_CHILD_SUBREAPER, was_subreaper) == 0);
  puts("PASS: inherited lock remains held by grandchild after owner/child exit; writer resumes only after final holder is reaped");
  return 0;
#endif
}
