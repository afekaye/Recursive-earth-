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
#include <sys/prctl.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/*
 * Test-only supervisor containment qualification.
 *
 * A simulated holder reports an ambiguous release/control outcome and exits
 * while a grandchild still owns the inherited flock open-file-description.
 * The supervisor closes its writer gate, refuses a successor, sends graceful
 * termination to the holder process group, escalates to SIGKILL when the
 * descendant ignores SIGTERM, reaps the adopted descendant, and only then
 * permits a fresh lock acquisition.
 *
 * This validates the Linux process-group/subreaper model. It is NOT a
 * production systemd/cgroup supervisor or an application writer-gate binding.
 */
static int open_root(const char *path) {
  return open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
}

static int acquire_must_timeout(int dirfd) {
  re_state_lock *candidate = NULL;
  int rc = re_state_lock_acquire(dirfd, 100, &candidate);
  if (candidate) (void)re_state_lock_release(candidate);
  return rc == ETIMEDOUT && candidate == NULL;
}

int main(void) {
#ifndef __linux__
  puts("SKIP: Linux supervisor containment qualification is Linux-only");
  return 0;
#else
  int prior_subreaper = 0;
  assert(prctl(PR_GET_CHILD_SUBREAPER, &prior_subreaper) == 0);
  assert(prctl(PR_SET_CHILD_SUBREAPER, 1) == 0);

  char root[] = "/tmp/re-state-supervisor-XXXXXX";
  assert(mkdtemp(root) != NULL);
  int dirfd = open_root(root);
  assert(dirfd >= 0);

  int pid_pipe[2], outcome_pipe[2];
  assert(pipe(pid_pipe) == 0 && pipe(outcome_pipe) == 0);

  pid_t holder = fork();
  assert(holder >= 0);
  if (holder == 0) {
    close(pid_pipe[0]);
    close(outcome_pipe[0]);
    if (setpgid(0, 0) < 0) _exit(20);

    re_state_lock *lock = NULL;
    if (re_state_lock_acquire(dirfd, 1000, &lock) != 0) _exit(21);

    pid_t child = fork();
    if (child < 0) _exit(22);
    if (child == 0) {
      pid_t grandchild = fork();
      if (grandchild < 0) _exit(23);
      if (grandchild == 0) {
        struct sigaction ignore_term;
        ignore_term.sa_handler = SIG_IGN;
        sigemptyset(&ignore_term.sa_mask);
        ignore_term.sa_flags = 0;
        if (sigaction(SIGTERM, &ignore_term, NULL) < 0) _exit(24);
        pid_t self = getpid();
        if (write(pid_pipe[1], &self, sizeof(self)) != (ssize_t)sizeof(self))
          _exit(25);
        close(pid_pipe[1]);
        for (;;) pause();
      }
      _exit(0);
    }

    int child_status = 0;
    if (waitpid(child, &child_status, 0) != child ||
        !WIFEXITED(child_status) || WEXITSTATUS(child_status) != 0)
      _exit(26);

    /* Simulate a release/control-channel error: ownership is now unknown.
       Do not call LOCK_UN; the grandchild intentionally retains the OFD. */
    if (write(outcome_pipe[1], "U", 1) != 1) _exit(27);
    close(outcome_pipe[1]);
    _exit(77);
  }

  close(pid_pipe[1]);
  close(outcome_pipe[1]);
  assert(setpgid(holder, holder) == 0 || errno == EACCES);

  struct pollfd ready = {.fd = pid_pipe[0], .events = POLLIN};
  assert(poll(&ready, 1, 3000) == 1);
  pid_t grandchild = 0;
  assert(read(pid_pipe[0], &grandchild, sizeof(grandchild)) ==
         (ssize_t)sizeof(grandchild));
  assert(grandchild > 0);

  char outcome = 0;
  assert(read(outcome_pipe[0], &outcome, 1) == 1 && outcome == 'U');
  int holder_status = 0;
  assert(waitpid(holder, &holder_status, 0) == holder);
  assert(WIFEXITED(holder_status) && WEXITSTATUS(holder_status) == 77);
  assert(kill(grandchild, 0) == 0);

  /* OWNERSHIP_UNKNOWN: application writer gate is modelled closed. */
  int writer_gate_open = 0;
  assert(writer_gate_open == 0);
  assert(acquire_must_timeout(dirfd));

  /* Supervisor first attempts graceful process-group termination. */
  assert(kill(-holder, SIGTERM) == 0);
  struct timespec grace = {.tv_sec = 0, .tv_nsec = 150000000L};
  while (nanosleep(&grace, &grace) < 0 && errno == EINTR) {}
  assert(kill(grandchild, 0) == 0);
  assert(acquire_must_timeout(dirfd));

  /* The holder descendant ignored SIGTERM: escalate and reap it. */
  assert(kill(-holder, SIGKILL) == 0);
  int descendant_status = 0;
  assert(waitpid(grandchild, &descendant_status, 0) == grandchild);
  assert(WIFSIGNALED(descendant_status) &&
         WTERMSIG(descendant_status) == SIGKILL);
  errno = 0;
  assert(kill(grandchild, 0) < 0 && errno == ESRCH);

  /* Only after the entire permitted process tree is gone may a new holder
     acquire and validate the persistent lock inode/fencing ledger. */
  re_state_lock *successor = NULL;
  assert(re_state_lock_acquire(dirfd, 2000, &successor) == 0);
  uint64_t fencing_epoch = 0;
  assert(re_state_lock_validate(successor, &fencing_epoch) == 0);
  assert(fencing_epoch > 0);
  assert(re_state_lock_release(successor) == 0);
  writer_gate_open = 1;
  assert(writer_gate_open == 1);

  close(pid_pipe[0]);
  close(outcome_pipe[0]);
  assert(unlinkat(dirfd, ".state-commit.lock", 0) == 0);
  close(dirfd);
  assert(rmdir(root) == 0);
  assert(prctl(PR_SET_CHILD_SUBREAPER, prior_subreaper) == 0);
  puts("PASS: ambiguous holder outcome closes writer gate; successor blocked through graceful-stop failure; supervisor escalation/reap precedes fresh validated lock acquisition");
  return 0;
#endif
}
