#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

enum { WAIT_TIMEOUT_SECONDS = 5, REPETITIONS = 100 };

typedef struct {
  pthread_mutex_t mu;
  int armed_errno;
  unsigned injected;
} fault_plan;

typedef struct {
  pthread_mutex_t mu;
  pthread_cond_t cv;
  int fd;
  unsigned active;
  int closing;
  int close_done;
  int close_error;
  int entered;
  int start_error;
  int release;
  int operation_errno;
  int release_error;
} directory_cap;

typedef struct {
  directory_cap *cap;
  int held;
} operation_ref;

typedef struct {
  directory_cap *cap;
  fault_plan *plan;
} operation_ctx;

static struct timespec deadline_after_seconds(int seconds) {
  struct timespec deadline;
  (void)clock_gettime(CLOCK_REALTIME, &deadline);
  deadline.tv_sec += seconds;
  return deadline;
}

static int wait_until_flag(pthread_cond_t *cv, pthread_mutex_t *mu,
                           const int *flag) {
  struct timespec deadline = deadline_after_seconds(WAIT_TIMEOUT_SECONDS);
  while (!*flag) {
    int rc = pthread_cond_timedwait(cv, mu, &deadline);
    if (rc == ETIMEDOUT) return ETIMEDOUT;
    if (rc != 0) return rc;
  }
  return 0;
}

static int fstatat_injected(fault_plan *plan, int dirfd, const char *path,
                            struct stat *st, int flags) {
  pthread_mutex_lock(&plan->mu);
  int injected_errno = plan->armed_errno;
  if (injected_errno) {
    plan->armed_errno = 0;
    plan->injected++;
  }
  pthread_mutex_unlock(&plan->mu);
  if (injected_errno) {
    errno = injected_errno;
    return -1;
  }
  return fstatat(dirfd, path, st, flags);
}

static int begin_operation(directory_cap *cap, operation_ref *ref) {
  int rc = pthread_mutex_lock(&cap->mu);
  if (rc != 0) return rc;
  if (cap->closing || cap->fd < 0 || ref->held) {
    pthread_mutex_unlock(&cap->mu);
    return EBADF;
  }
  cap->active++;
  ref->held = 1;
  ref->cap = cap;
  pthread_mutex_unlock(&cap->mu);
  return 0;
}

static int end_operation(operation_ref *ref) {
  if (!ref || !ref->held || !ref->cap) return EALREADY;
  directory_cap *cap = ref->cap;
  pthread_mutex_lock(&cap->mu);
  if (cap->active == 0) {
    cap->release_error = 1;
    pthread_mutex_unlock(&cap->mu);
    return EPROTO;
  }
  cap->active--;
  ref->held = 0;
  if (cap->active == 0) pthread_cond_broadcast(&cap->cv);
  pthread_mutex_unlock(&cap->mu);
  return 0;
}

static void *operation_thread(void *arg) {
  operation_ctx *ctx = arg;
  operation_ref ref = {0};
  int begin_rc = begin_operation(ctx->cap, &ref);

  pthread_mutex_lock(&ctx->cap->mu);
  ctx->cap->start_error = begin_rc;
  ctx->cap->entered = 1;
  pthread_cond_broadcast(&ctx->cap->cv);
  if (begin_rc != 0) {
    pthread_mutex_unlock(&ctx->cap->mu);
    return (void *)(long)begin_rc;
  }

  struct timespec deadline = deadline_after_seconds(WAIT_TIMEOUT_SECONDS);
  while (!ctx->cap->release) {
    int wait_rc = pthread_cond_timedwait(&ctx->cap->cv, &ctx->cap->mu,
                                         &deadline);
    if (wait_rc != 0) {
      ctx->cap->operation_errno = wait_rc;
      pthread_mutex_unlock(&ctx->cap->mu);
      int end_rc = end_operation(&ref);
      return (void *)(long)(end_rc ? end_rc : wait_rc);
    }
  }
  int fd = ctx->cap->fd;
  pthread_mutex_unlock(&ctx->cap->mu);

  struct stat st;
  errno = 0;
  int syscall_rc = fstatat_injected(ctx->plan, fd, ".", &st,
                                    AT_SYMLINK_NOFOLLOW);
  int syscall_errno = syscall_rc == -1 ? errno : 0;
  pthread_mutex_lock(&ctx->cap->mu);
  ctx->cap->operation_errno = syscall_errno;
  pthread_mutex_unlock(&ctx->cap->mu);

  int end_rc = end_operation(&ref);
  if (end_rc != 0) return (void *)(long)end_rc;
  if (end_operation(&ref) != EALREADY) return (void *)1L;
  return NULL;
}

static void *close_thread(void *arg) {
  directory_cap *cap = arg;
  pthread_mutex_lock(&cap->mu);
  cap->closing = 1;
  pthread_cond_broadcast(&cap->cv);

  struct timespec deadline = deadline_after_seconds(WAIT_TIMEOUT_SECONDS);
  while (cap->active != 0) {
    int wait_rc = pthread_cond_timedwait(&cap->cv, &cap->mu, &deadline);
    if (wait_rc != 0) {
      cap->close_error = wait_rc;
      cap->close_done = 1;
      pthread_cond_broadcast(&cap->cv);
      pthread_mutex_unlock(&cap->mu);
      return (void *)(long)wait_rc;
    }
  }

  int fd = cap->fd;
  cap->fd = -1;
  pthread_mutex_unlock(&cap->mu);

  int close_rc = close(fd);
  int close_errno = close_rc == 0 ? 0 : errno;
  pthread_mutex_lock(&cap->mu);
  cap->close_error = close_errno;
  cap->close_done = 1;
  pthread_cond_broadcast(&cap->cv);
  pthread_mutex_unlock(&cap->mu);
  return (void *)(long)close_errno;
}

static int run_case(const char *path, int injected_errno) {
  directory_cap cap;
  fault_plan plan;
  memset(&cap, 0, sizeof(cap));
  memset(&plan, 0, sizeof(plan));
  cap.fd = -1;
  int cap_mu_ready = 0, cv_ready = 0, plan_mu_ready = 0;
  int op_started = 0, close_started = 0;
  pthread_t op, closer;
  int failed = 0;

  int rc = pthread_mutex_init(&cap.mu, NULL);
  if (rc != 0) {
    failed = 1;
    goto cleanup;
  }
  cap_mu_ready = 1;
  rc = pthread_cond_init(&cap.cv, NULL);
  if (rc != 0) {
    failed = 1;
    goto cleanup;
  }
  cv_ready = 1;
  rc = pthread_mutex_init(&plan.mu, NULL);
  if (rc != 0) {
    failed = 1;
    goto cleanup;
  }
  plan_mu_ready = 1;

  cap.fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (cap.fd < 0) {
    perror("open directory");
    failed = 1;
    goto cleanup;
  }
  plan.armed_errno = injected_errno;
  operation_ctx ctx = {&cap, &plan};

  rc = pthread_create(&op, NULL, operation_thread, &ctx);
  if (rc != 0) {
    fprintf(stderr, "pthread_create operation: %s\n", strerror(rc));
    failed = 1;
    goto cleanup;
  }
  op_started = 1;

  pthread_mutex_lock(&cap.mu);
  rc = wait_until_flag(&cap.cv, &cap.mu, &cap.entered);
  int start_error = cap.start_error;
  pthread_mutex_unlock(&cap.mu);
  if (rc != 0 || start_error != 0) {
    failed = 1;
    goto release_and_join;
  }

  rc = pthread_create(&closer, NULL, close_thread, &cap);
  if (rc != 0) {
    fprintf(stderr, "pthread_create close: %s\n", strerror(rc));
    failed = 1;
    goto release_and_join;
  }
  close_started = 1;

  pthread_mutex_lock(&cap.mu);
  rc = wait_until_flag(&cap.cv, &cap.mu, &cap.closing);
  int close_waited = (rc == 0 && !cap.close_done && cap.active == 1);
  cap.release = 1;
  pthread_cond_broadcast(&cap.cv);
  pthread_mutex_unlock(&cap.mu);
  if (rc != 0 || !close_waited) failed = 1;
  goto join_threads;

release_and_join:
  pthread_mutex_lock(&cap.mu);
  cap.release = 1;
  pthread_cond_broadcast(&cap.cv);
  pthread_mutex_unlock(&cap.mu);

join_threads: {
    void *op_result = NULL, *close_result = NULL;
    if (op_started && pthread_join(op, &op_result) != 0) failed = 1;
    if (close_started && pthread_join(closer, &close_result) != 0) failed = 1;

    pthread_mutex_lock(&cap.mu);
    int pass = !failed && op_result == NULL && close_result == NULL &&
      cap.operation_errno == injected_errno && cap.active == 0 &&
      cap.close_done && cap.close_error == 0 && cap.fd == -1 &&
      !cap.release_error &&
      plan.injected == (injected_errno ? 1U : 0U);
    if (!pass) {
      fprintf(stderr,
        "FAIL inject=%d op=%ld close=%ld syscall_errno=%d active=%u close_done=%d close_error=%d fd=%d release_error=%d injections=%u\n",
        injected_errno, (long)op_result, (long)close_result,
        cap.operation_errno, cap.active, cap.close_done, cap.close_error,
        cap.fd, cap.release_error, plan.injected);
      failed = 1;
    }
    pthread_mutex_unlock(&cap.mu);
  }

cleanup:
  if (cap_mu_ready) {
    pthread_mutex_lock(&cap.mu);
    int fd = cap.fd;
    cap.fd = -1;
    pthread_mutex_unlock(&cap.mu);
    if (fd >= 0 && close(fd) != 0) {
      perror("cleanup close");
      failed = 1;
    }
  }
  if (plan_mu_ready) pthread_mutex_destroy(&plan.mu);
  if (cv_ready) pthread_cond_destroy(&cap.cv);
  if (cap_mu_ready) pthread_mutex_destroy(&cap.mu);
  return failed ? 1 : 0;
}

int main(void) {
  char path[] = "/tmp/re-dirfd-syscall-fault-XXXXXX";
  if (!mkdtemp(path)) {
    perror("mkdtemp");
    return 1;
  }
  int failed = 0;
  for (unsigned i = 0; i < REPETITIONS; ++i) {
    failed |= run_case(path, 0);
    failed |= run_case(path, EIO);
    failed |= run_case(path, EBADF);
  }
  if (rmdir(path) != 0) {
    perror("rmdir");
    failed = 1;
  }
  if (failed) return 1;
  printf("PASS: %d cycles each of real fstatat success and deterministic EIO/EBADF syscall-boundary failures; bounded waits, cleanup and exactly-once release verified\n", REPETITIONS);
  return 0;
}
