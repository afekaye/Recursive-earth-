#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef struct {
  pthread_mutex_t mu;
  pthread_cond_t cv;
  int fd;
  unsigned active;
  int closing;
  int close_requested;
  int close_done;
  int operation_entered;
  int release_operation;
  int operation_ok;
} directory_cap;

static int begin_operation(directory_cap *cap, int *fd_out) {
  int rc = pthread_mutex_lock(&cap->mu);
  if (rc) return rc;
  if (cap->closing || cap->fd < 0) {
    pthread_mutex_unlock(&cap->mu);
    return EBADF;
  }
  cap->active++;
  *fd_out = cap->fd;
  pthread_mutex_unlock(&cap->mu);
  return 0;
}

static void end_operation(directory_cap *cap) {
  pthread_mutex_lock(&cap->mu);
  if (--cap->active == 0) pthread_cond_broadcast(&cap->cv);
  pthread_mutex_unlock(&cap->mu);
}

static void *operation_thread(void *arg) {
  directory_cap *cap = arg;
  int fd = -1;
  if (begin_operation(cap, &fd) != 0) return NULL;

  pthread_mutex_lock(&cap->mu);
  cap->operation_entered = 1;
  pthread_cond_broadcast(&cap->cv);
  while (!cap->release_operation) pthread_cond_wait(&cap->cv, &cap->mu);
  pthread_mutex_unlock(&cap->mu);

  struct stat st;
  int ok = fstat(fd, &st) == 0 && S_ISDIR(st.st_mode);
  pthread_mutex_lock(&cap->mu);
  cap->operation_ok = ok;
  pthread_mutex_unlock(&cap->mu);
  end_operation(cap);
  return NULL;
}

static void *close_thread(void *arg) {
  directory_cap *cap = arg;
  pthread_mutex_lock(&cap->mu);
  cap->closing = 1;
  cap->close_requested = 1;
  pthread_cond_broadcast(&cap->cv);
  while (cap->active != 0) pthread_cond_wait(&cap->cv, &cap->mu);

  int fd = cap->fd;
  cap->fd = -1;
  pthread_mutex_unlock(&cap->mu);

  int close_rc = close(fd);
  pthread_mutex_lock(&cap->mu);
  cap->close_done = close_rc == 0;
  pthread_cond_broadcast(&cap->cv);
  pthread_mutex_unlock(&cap->mu);
  return NULL;
}

static int run_once(const char *path, unsigned iteration) {
  directory_cap cap;
  memset(&cap, 0, sizeof(cap));
  cap.fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (cap.fd < 0) return 1;
  int stale_fd = cap.fd;
  if (pthread_mutex_init(&cap.mu, NULL) || pthread_cond_init(&cap.cv, NULL)) {
    close(cap.fd);
    return 1;
  }

  pthread_t op, closer;
  if (pthread_create(&op, NULL, operation_thread, &cap)) return 1;
  pthread_mutex_lock(&cap.mu);
  while (!cap.operation_entered) pthread_cond_wait(&cap.cv, &cap.mu);
  pthread_mutex_unlock(&cap.mu);

  if (pthread_create(&closer, NULL, close_thread, &cap)) return 1;
  pthread_mutex_lock(&cap.mu);
  while (!cap.close_requested) pthread_cond_wait(&cap.cv, &cap.mu);
  int closed_early = cap.close_done;
  pthread_mutex_unlock(&cap.mu);

  int rejected_new_work = begin_operation(&cap, &(int){-1}) == EBADF;
  pthread_mutex_lock(&cap.mu);
  cap.release_operation = 1;
  pthread_cond_broadcast(&cap.cv);
  pthread_mutex_unlock(&cap.mu);

  pthread_join(op, NULL);
  pthread_join(closer, NULL);

  int pass = !closed_early && rejected_new_work && cap.operation_ok &&
             cap.close_done && cap.fd == -1 && cap.active == 0;
  pthread_cond_destroy(&cap.cv);
  pthread_mutex_destroy(&cap.mu);
  if (pass) {
    char marker[512];
    int n = snprintf(marker, sizeof(marker), "%s/reuse-marker-%u", path, iteration);
    if (n < 0 || (size_t)n >= sizeof(marker)) return 1;
    int replacement_fd = open(marker, O_CREAT | O_EXCL | O_RDWR | O_CLOEXEC, 0600);
    if (replacement_fd < 0) return 1;
    struct stat replacement_stat;
    int reused = replacement_fd == stale_fd &&
                 fstat(stale_fd, &replacement_stat) == 0 &&
                 S_ISREG(replacement_stat.st_mode);
    int cleanup_ok = close(replacement_fd) == 0 && unlink(marker) == 0;
    if (!reused || !cleanup_ok) {
      fprintf(stderr, "FAIL: descriptor reuse iteration %u (stale=%d replacement=%d reused=%d cleanup=%d)\\n",
              iteration, stale_fd, replacement_fd, reused, cleanup_ok);
      return 1;
    }
  }
  if (!pass) {
    fprintf(stderr, "FAIL: lifecycle iteration %u (early=%d reject=%d op=%d close=%d active=%u)\n",
            iteration, closed_early, rejected_new_work, cap.operation_ok,
            cap.close_done, cap.active);
    return 1;
  }
  return 0;
}

int main(void) {
  char path[] = "/tmp/re-dirfd-lifecycle-XXXXXX";
  if (!mkdtemp(path)) {
    perror("mkdtemp");
    return 1;
  }
  for (unsigned i = 0; i < 500; i++) {
    if (run_once(path, i)) {
      rmdir(path);
      return 1;
    }
  }
  if (rmdir(path)) {
    perror("rmdir");
    return 1;
  }
  puts("PASS: 500 deterministic close-vs-in-flight-operation cycles plus immediate descriptor-number reuse checks; stale raw fd integers can name a different file, while the closed capability rejects new work");
  return 0;
}
