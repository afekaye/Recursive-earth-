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

typedef struct { pthread_mutex_t mu; int armed_errno; unsigned injected; } fault_plan;
typedef struct {
  pthread_mutex_t mu; pthread_cond_t cv; int fd; unsigned active;
  int closing, close_done, close_error, entered, start_error, release;
  int operation_errno, release_error;
} directory_cap;
typedef struct { directory_cap *cap; int held; } operation_ref;
typedef struct { directory_cap *cap; fault_plan *plan; } operation_ctx;

static struct timespec deadline_after_seconds(int seconds) {
  struct timespec d; (void)clock_gettime(CLOCK_REALTIME, &d); d.tv_sec += seconds; return d;
}
static int wait_until_flag(pthread_cond_t *cv, pthread_mutex_t *mu, const int *flag) {
  struct timespec d = deadline_after_seconds(WAIT_TIMEOUT_SECONDS);
  while (!*flag) { int rc = pthread_cond_timedwait(cv, mu, &d); if (rc) return rc; }
  return 0;
}
static int fstatat_injected(fault_plan *p, int fd, const char *path, struct stat *st, int flags) {
  pthread_mutex_lock(&p->mu); int e = p->armed_errno;
  if (e) { p->armed_errno = 0; p->injected++; }
  pthread_mutex_unlock(&p->mu);
  if (e) { errno = e; return -1; }
  return fstatat(fd, path, st, flags);
}
static int begin_operation(directory_cap *c, operation_ref *r) {
  int rc = pthread_mutex_lock(&c->mu); if (rc) return rc;
  if (c->closing || c->fd < 0 || r->held) { pthread_mutex_unlock(&c->mu); return EBADF; }
  c->active++; r->held = 1; r->cap = c; pthread_mutex_unlock(&c->mu); return 0;
}
static int end_operation(operation_ref *r) {
  if (!r || !r->held || !r->cap) return EALREADY;
  directory_cap *c = r->cap; pthread_mutex_lock(&c->mu);
  if (!c->active) { c->release_error = 1; pthread_mutex_unlock(&c->mu); return EPROTO; }
  c->active--; r->held = 0; if (!c->active) pthread_cond_broadcast(&c->cv);
  pthread_mutex_unlock(&c->mu); return 0;
}
static void *operation_thread(void *arg) {
  operation_ctx *x = arg; operation_ref r = {0}; int begin_rc = begin_operation(x->cap, &r);
  pthread_mutex_lock(&x->cap->mu); x->cap->start_error = begin_rc; x->cap->entered = 1;
  pthread_cond_broadcast(&x->cap->cv);
  if (begin_rc) { pthread_mutex_unlock(&x->cap->mu); return (void *)(long)begin_rc; }
  struct timespec d = deadline_after_seconds(WAIT_TIMEOUT_SECONDS);
  while (!x->cap->release) {
    int wr = pthread_cond_timedwait(&x->cap->cv, &x->cap->mu, &d);
    if (wr) { x->cap->operation_errno = wr; pthread_mutex_unlock(&x->cap->mu);
      int er = end_operation(&r); return (void *)(long)(er ? er : wr); }
  }
  int fd = x->cap->fd; pthread_mutex_unlock(&x->cap->mu);
  struct stat st; errno = 0;
  int sr = fstatat_injected(x->plan, fd, ".", &st, AT_SYMLINK_NOFOLLOW);
  int se = sr == -1 ? errno : 0;
  pthread_mutex_lock(&x->cap->mu); x->cap->operation_errno = se; pthread_mutex_unlock(&x->cap->mu);
  int er = end_operation(&r); if (er) return (void *)(long)er;
  if (end_operation(&r) != EALREADY) return (void *)1L;
  return NULL;
}
static void *close_thread(void *arg) {
  directory_cap *c = arg; pthread_mutex_lock(&c->mu); c->closing = 1; pthread_cond_broadcast(&c->cv);
  struct timespec d = deadline_after_seconds(WAIT_TIMEOUT_SECONDS);
  while (c->active) {
    int wr = pthread_cond_timedwait(&c->cv, &c->mu, &d);
    if (wr) { c->close_error = wr; c->close_done = 1; pthread_cond_broadcast(&c->cv);
      pthread_mutex_unlock(&c->mu); return (void *)(long)wr; }
  }
  int fd = c->fd; c->fd = -1; pthread_mutex_unlock(&c->mu);
  int cr = close(fd); int ce = cr == 0 ? 0 : errno;
  pthread_mutex_lock(&c->mu); c->close_error = ce; c->close_done = 1;
  pthread_cond_broadcast(&c->cv); pthread_mutex_unlock(&c->mu); return (void *)(long)ce;
}
static int run_case(const char *path, int injected_errno) {
  directory_cap c; fault_plan p; memset(&c, 0, sizeof(c)); memset(&p, 0, sizeof(p)); c.fd = -1;
  int cm = 0, cv = 0, pm = 0, op_started = 0, close_started = 0, failed = 0;
  pthread_t op, closer; int rc = pthread_mutex_init(&c.mu, NULL);
  if (rc) return 1; cm = 1;
  rc = pthread_cond_init(&c.cv, NULL); if (rc) { failed = 1; goto cleanup; } cv = 1;
  rc = pthread_mutex_init(&p.mu, NULL); if (rc) { failed = 1; goto cleanup; } pm = 1;
  c.fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (c.fd < 0) { perror("open directory"); failed = 1; goto cleanup; }
  p.armed_errno = injected_errno; operation_ctx ctx = {&c, &p};
  rc = pthread_create(&op, NULL, operation_thread, &ctx);
  if (rc) { fprintf(stderr, "pthread_create operation: %s\n", strerror(rc)); failed = 1; goto cleanup; }
  op_started = 1;
  pthread_mutex_lock(&c.mu); rc = wait_until_flag(&c.cv, &c.mu, &c.entered);
  int start_error = c.start_error; pthread_mutex_unlock(&c.mu);
  if (rc || start_error) { failed = 1; goto release_and_join; }
  rc = pthread_create(&closer, NULL, close_thread, &c);
  if (rc) { fprintf(stderr, "pthread_create close: %s\n", strerror(rc)); failed = 1; goto release_and_join; }
  close_started = 1;
  pthread_mutex_lock(&c.mu); rc = wait_until_flag(&c.cv, &c.mu, &c.closing);
  int waited = !rc && !c.close_done && c.active == 1;
  c.release = 1; pthread_cond_broadcast(&c.cv); pthread_mutex_unlock(&c.mu);
  if (rc || !waited) failed = 1;
  goto join_threads;
release_and_join:
  pthread_mutex_lock(&c.mu); c.release = 1; pthread_cond_broadcast(&c.cv); pthread_mutex_unlock(&c.mu);
join_threads: {
    void *or = NULL, *cr = NULL;
    if (op_started && pthread_join(op, &or) != 0) failed = 1;
    if (close_started && pthread_join(closer, &cr) != 0) failed = 1;
    pthread_mutex_lock(&c.mu);
    int pass = !failed && or == NULL && cr == NULL && c.operation_errno == injected_errno &&
      c.active == 0 && c.close_done && c.close_error == 0 && c.fd == -1 &&
      !c.release_error && p.injected == (injected_errno ? 1U : 0U);
    if (!pass) {
      fprintf(stderr, "FAIL inject=%d op=%ld close=%ld syscall_errno=%d active=%u close_done=%d close_error=%d fd=%d release_error=%d injections=%u\n",
        injected_errno, (long)or, (long)cr, c.operation_errno, c.active, c.close_done,
        c.close_error, c.fd, c.release_error, p.injected); failed = 1;
    }
    pthread_mutex_unlock(&c.mu);
  }
cleanup:
  if (cm) { pthread_mutex_lock(&c.mu); int fd = c.fd; c.fd = -1; pthread_mutex_unlock(&c.mu);
    if (fd >= 0 && close(fd) != 0) { perror("cleanup close"); failed = 1; } }
  if (pm) pthread_mutex_destroy(&p.mu); if (cv) pthread_cond_destroy(&c.cv); if (cm) pthread_mutex_destroy(&c.mu);
  return failed ? 1 : 0;
}
int main(void) {
  char path[] = "/tmp/re-dirfd-syscall-fault-XXXXXX";
  if (!mkdtemp(path)) { perror("mkdtemp"); return 1; }
  int failed = 0;
  for (unsigned i = 0; i < REPETITIONS; ++i) {
    failed |= run_case(path, 0); failed |= run_case(path, EIO); failed |= run_case(path, EBADF);
  }
  if (rmdir(path) != 0) { perror("rmdir"); failed = 1; }
  if (failed) return 1;
  printf("PASS: %d cycles each of real fstatat success and deterministic EIO/EBADF syscall-boundary failures; bounded waits, cleanup and exactly-once release verified\n", REPETITIONS);
  return 0;
}
