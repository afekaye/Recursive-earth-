#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

typedef struct {
  re_dir *directory;
  pthread_barrier_t *ready;
  pthread_barrier_t *release;
  int result;
} mutex_hold_context;

static void *hold_directory_mutex(void *opaque) {
  mutex_hold_context *context = opaque;
  context->result = re_dir_test_hold_mutex(context->directory, context->ready, context->release);
  return NULL;
}

static void require(int condition, const char *message) {
  if (!condition) {
    fprintf(stderr, "FAIL: %s\n", message);
    exit(1);
  }
}

int main(void) {
  char root[] = "/tmp/re-native-fork-mutex-XXXXXX";
  require(mkdtemp(root) != NULL, "create private temporary directory");

  re_dir *parent = NULL;
  re_dir *competitor = NULL;
  re_file *pinned_file = NULL;
  require(re_dir_open_trusted(root, &parent) == 0, "open parent directory capability");
  require(re_dir_lock_exclusive(parent) == 0, "parent acquires directory-inode flock");
  require(re_dir_create_exclusive(parent, "pinned.dat", 0600, &pinned_file) == 0,
          "create file capability before fork");

  pthread_barrier_t mutex_ready;
  pthread_barrier_t mutex_release;
  require(pthread_barrier_init(&mutex_ready, NULL, 2) == 0, "initialize mutex-ready barrier");
  require(pthread_barrier_init(&mutex_release, NULL, 2) == 0, "initialize mutex-release barrier");
  mutex_hold_context hold = {
    .directory = parent, .ready = &mutex_ready, .release = &mutex_release, .result = 0
  };
  pthread_t holder;
  require(pthread_create(&holder, NULL, hold_directory_mutex, &hold) == 0,
          "start thread that holds native directory mutex");

  int barrier_rc = pthread_barrier_wait(&mutex_ready);
  require(barrier_rc == 0 || barrier_rc == PTHREAD_BARRIER_SERIAL_THREAD,
          "wait until native directory mutex is held");

  int result_pipe[2];
  require(pipe(result_pipe) == 0, "create fork-child result pipe");
  pid_t child = fork();
  require(child >= 0, "fork while another parent thread holds native mutex");
  if (child == 0) {
    alarm(3);
    close(result_pipe[0]);
    uint32_t failures = 0;
    char byte = 0;
    size_t bytes_read = 0;

    /* These calls must reject before touching the mutex held by a vanished thread. */
    if (re_dir_unlock(parent) != ECHILD) failures |= 1u << 0;
    if (re_dir_assert_locked(parent) != ECHILD) failures |= 1u << 1;
    if (re_dir_sync(parent) != ECHILD) failures |= 1u << 2;
    if (re_dir_close(parent) != ECHILD) failures |= 1u << 3;
    if (re_dir_destroy(parent) != ECHILD) failures |= 1u << 4;
    if (re_file_read(pinned_file, &byte, sizeof(byte), &bytes_read) != ECHILD) failures |= 1u << 5;
    if (re_file_close(pinned_file) != ECHILD) failures |= 1u << 6;
    if (re_file_destroy(pinned_file) != ECHILD) failures |= 1u << 7;

    ssize_t result_written = write(result_pipe[1], &failures, sizeof(failures));
    if (result_written != (ssize_t)sizeof(failures)) failures |= 1u << 8;
    close(result_pipe[1]);
    _exit(failures == 0 ? 0 : 30);
  }

  close(result_pipe[1]);
  struct pollfd child_result = { .fd = result_pipe[0], .events = POLLIN | POLLHUP };
  int poll_result = poll(&child_result, 1, 5000);
  uint32_t failure_mask = UINT32_MAX;
  ssize_t result_bytes = poll_result > 0
    ? read(result_pipe[0], &failure_mask, sizeof(failure_mask))
    : -1;
  close(result_pipe[0]);

  /* Always release the parent thread so a failed child cannot strand the test harness. */
  barrier_rc = pthread_barrier_wait(&mutex_release);
  int release_ok = barrier_rc == 0 || barrier_rc == PTHREAD_BARRIER_SERIAL_THREAD;
  int join_rc = pthread_join(holder, NULL);
  pthread_barrier_destroy(&mutex_ready);
  pthread_barrier_destroy(&mutex_release);

  int child_status = 0;
  require(waitpid(child, &child_status, 0) == child, "wait for fork child");
  require(release_ok && join_rc == 0 && hold.result == 0,
          "parent thread releases inherited mutex after child check");
  require(WIFEXITED(child_status) && WEXITSTATUS(child_status) == 0,
          "fork child completes without deadlocking on inherited pthread mutex");
  require(result_bytes == (ssize_t)sizeof(failure_mask) && failure_mask == 0,
          "all inherited directory and file operations fail with ECHILD before mutex access");

  require(re_dir_assert_locked(parent) == 0, "child did not unlock parent's flock");
  require(re_dir_open_trusted(root, &competitor) == 0, "open independent competing capability");
  require(re_dir_lock_exclusive(competitor) == EBUSY,
          "parent lock remains held after fork-child unlock attempt");
  require(re_dir_unlock(parent) == 0, "parent releases its own flock");
  require(re_dir_lock_exclusive(competitor) == 0, "competitor acquires after parent unlock");
  require(re_dir_unlock(competitor) == 0, "competitor releases lock");

  require(re_file_close(pinned_file) == 0, "close parent file capability");
  require(re_file_destroy(pinned_file) == 0, "destroy parent file capability");
  require(re_dir_unlink(parent, "pinned.dat") == 0, "remove pinned test file");
  require(re_dir_close(parent) == 0, "close parent directory capability");
  require(re_dir_close(competitor) == 0, "close competing directory capability");
  require(re_dir_destroy(parent) == 0, "destroy parent directory capability");
  require(re_dir_destroy(competitor) == 0, "destroy competing directory capability");
  require(rmdir(root) == 0, "remove empty temporary directory");

  puts("PASS: fork child rejects inherited capabilities before touching a pthread mutex held by a vanished thread");
  return 0;
}
