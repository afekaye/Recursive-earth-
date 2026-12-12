#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef struct { pthread_mutex_t mu; int armed_errno; unsigned injected; } fault_plan;
typedef struct {
  pthread_mutex_t mu; pthread_cond_t cv; int fd; unsigned active;
  int closing, close_done, entered, release, operation_errno, release_error;
} directory_cap;
typedef struct { directory_cap *cap; int held; } operation_ref;
typedef struct { directory_cap *cap; fault_plan *plan; } operation_ctx;

static int fstatat_injected(fault_plan *p, int fd, const char *path,
                            struct stat *st, int flags) {
  pthread_mutex_lock(&p->mu);
  int e = p->armed_errno;
  if (e) { p->armed_errno = 0; p->injected++; }
  pthread_mutex_unlock(&p->mu);
  if (e) { errno = e; return -1; }
  return fstatat(fd, path, st, flags);
}
static int begin_operation(directory_cap *c, operation_ref *r) {
  pthread_mutex_lock(&c->mu);
  if (c->closing || c->fd < 0 || r->held) {
    pthread_mutex_unlock(&c->mu); return EBADF;
  }
  c->active++; r->cap = c; r->held = 1;
  pthread_mutex_unlock(&c->mu); return 0;
}
static int end_operation(operation_ref *r) {
  if (!r || !r->held || !r->cap) return EALREADY;
  directory_cap *c = r->cap;
  pthread_mutex_lock(&c->mu);
  if (!c->active) { c->release_error = 1; pthread_mutex_unlock(&c->mu); return EPROTO; }
  c->active--; r->held = 0;
  if (!c->active) pthread_cond_broadcast(&c->cv);
  pthread_mutex_unlock(&c->mu); return 0;
}
static void *operation_thread(void *arg) {
  operation_ctx *x = arg; operation_ref r = {0};
  int rc = begin_operation(x->cap, &r); if (rc) return (void *)(long)rc;
  pthread_mutex_lock(&x->cap->mu);
  x->cap->entered = 1; pthread_cond_broadcast(&x->cap->cv);
  while (!x->cap->release) pthread_cond_wait(&x->cap->cv, &x->cap->mu);
  int fd = x->cap->fd; pthread_mutex_unlock(&x->cap->mu);
  struct stat st; errno = 0;
  int sr = fstatat_injected(x->plan, fd, ".", &st, AT_SYMLINK_NOFOLLOW);
  int se = sr == -1 ? errno : 0;
  pthread_mutex_lock(&x->cap->mu); x->cap->operation_errno = se;
  pthread_mutex_unlock(&x->cap->mu);
  rc = end_operation(&r); if (rc) return (void *)(long)rc;
  if (end_operation(&r) != EALREADY) return (void *)1L;
  return NULL;
}
static void *close_thread(void *arg) {
  directory_cap *c = arg; pthread_mutex_lock(&c->mu); c->closing = 1;
  pthread_cond_broadcast(&c->cv);
  while (c->active) pthread_cond_wait(&c->cv, &c->mu);
  int fd = c->fd; c->fd = -1; pthread_mutex_unlock(&c->mu);
  int rc = close(fd); int e = errno;
  pthread_mutex_lock(&c->mu); c->close_done = rc == 0;
  pthread_cond_broadcast(&c->cv); pthread_mutex_unlock(&c->mu);
  return (void *)(long)(rc == 0 ? 0 : e);
}
static int run_case(const char *path, int injected_errno) {
  directory_cap c; fault_plan p; memset(&c, 0, sizeof(c)); memset(&p, 0, sizeof(p));
  if (pthread_mutex_init(&c.mu, NULL) || pthread_cond_init(&c.cv, NULL) || pthread_mutex_init(&p.mu, NULL)) return 1;
  c.fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC); if (c.fd < 0) return 1;
  p.armed_errno = injected_errno;
  operation_ctx ctx = {&c, &p}; pthread_t op, closer;
  if (pthread_create(&op, NULL, operation_thread, &ctx)) return 1;
  pthread_mutex_lock(&c.mu); while (!c.entered) pthread_cond_wait(&c.cv, &c.mu); pthread_mutex_unlock(&c.mu);
  if (pthread_create(&closer, NULL, close_thread, &c)) return 1;
  pthread_mutex_lock(&c.mu); while (!c.closing) pthread_cond_wait(&c.cv, &c.mu);
  int waited = !c.close_done && c.active == 1; c.release = 1; pthread_cond_broadcast(&c.cv); pthread_mutex_unlock(&c.mu);
  void *or = NULL, *cr = NULL; pthread_join(op, &or); pthread_join(closer, &cr);
  int pass = waited && or == NULL && cr == NULL && c.operation_errno == injected_errno &&
    c.active == 0 && c.close_done && c.fd == -1 && !c.release_error &&
    p.injected == (injected_errno ? 1U : 0U);
  if (!pass) fprintf(stderr, "FAIL inject=%d waited=%d op=%ld close=%ld errno=%d active=%u closed=%d fd=%d release_error=%d injections=%u\n",
    injected_errno, waited, (long)or, (long)cr, c.operation_errno, c.active, c.close_done, c.fd, c.release_error, p.injected);
  pthread_mutex_destroy(&p.mu); pthread_cond_destroy(&c.cv); pthread_mutex_destroy(&c.mu); return pass ? 0 : 1;
}
int main(void) {
  char path[] = "/tmp/re-dirfd-syscall-fault-XXXXXX";
  if (!mkdtemp(path)) { perror("mkdtemp"); return 1; }
  int failed = 0;
  for (unsigned i = 0; i < 100; ++i) {
    /* Do not short-circuit: collect all cases even after an earlier failure. */
    failed |= run_case(path, 0);
    failed |= run_case(path, EIO);
    failed |= run_case(path, EBADF);
  }
  if (rmdir(path)) { perror("rmdir"); failed = 1; }
  if (failed) return 1;
  puts("PASS: 100 cycles each of real fstatat success and deterministic EIO/EBADF syscall-boundary failures; exactly-once release and close-after-in-flight verified");
  return 0;
}
