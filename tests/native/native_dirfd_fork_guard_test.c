#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

static void require(int condition, const char *message) {
  if (!condition) {
    fprintf(stderr, "FAIL: %s\n", message);
    exit(1);
  }
}

static int write_byte(int fd, char value) {
  return write(fd, &value, 1) == 1 ? 0 : -1;
}

static int read_byte(int fd, char *value) {
  return read(fd, value, 1) == 1 ? 0 : -1;
}

int main(void) {
  char root[] = "/tmp/re-native-fork-guard-XXXXXX";
  require(mkdtemp(root) != NULL, "create private temporary directory");

  int owner_to_worker[2];
  int worker_to_owner[2];
  int worker_to_harness[2];
  require(pipe(owner_to_worker) == 0, "create owner-exit notification pipe");
  require(pipe(worker_to_owner) == 0, "create worker readiness pipe");
  require(pipe(worker_to_harness) == 0, "create worker result pipe");

  pid_t owner = fork();
  require(owner >= 0, "fork lock-owning process");
  if (owner == 0) {
    close(owner_to_worker[0]);
    close(worker_to_harness[0]);

    re_dir *parent = NULL;
    re_file *pinned_file = NULL;
    if (re_dir_open_trusted(root, &parent) != 0) _exit(10);
    if (re_dir_lock_exclusive(parent) != 0) _exit(11);
    if (re_dir_create_exclusive(parent, "pinned.dat", 0600, &pinned_file) != 0) _exit(12);

    pid_t worker = fork();
    if (worker < 0) _exit(13);
    if (worker == 0) {
      close(owner_to_worker[1]);
      close(worker_to_owner[0]);

      uint32_t failures = 0;
      char byte = 0;
      size_t bytes_read = 0;
      if (re_dir_unlock(parent) != ECHILD) failures |= 1u << 0;
      if (re_dir_assert_locked(parent) != ECHILD) failures |= 1u << 1;
      if (re_dir_sync(parent) != ECHILD) failures |= 1u << 2;
      if (re_dir_close(parent) != ECHILD) failures |= 1u << 3;
      if (re_dir_destroy(parent) != ECHILD) failures |= 1u << 4;
      if (re_file_read(pinned_file, &byte, sizeof(byte), &bytes_read) != ECHILD) failures |= 1u << 5;
      if (re_file_close(pinned_file) != ECHILD) failures |= 1u << 6;
      if (re_file_destroy(pinned_file) != ECHILD) failures |= 1u << 7;

      /* The child may open its own capability, but it cannot take the live parent's lock. */
      re_dir *child_owned = NULL;
      if (re_dir_open_trusted(root, &child_owned) != 0) failures |= 1u << 8;
      else if (re_dir_lock_exclusive(child_owned) != EBUSY) failures |= 1u << 9;

      if (write_byte(worker_to_owner[1], failures == 0 ? 'R' : 'F') != 0) failures |= 1u << 10;
      close(worker_to_owner[1]);

      /* Owner exits without unlocking. EOF means its kernel descriptors are gone. */
      char owner_signal = 0;
      if (read(owner_to_worker[0], &owner_signal, 1) != 0) failures |= 1u << 11;
      close(owner_to_worker[0]);

      /* The child's closed duplicate must not pin the flock after owner exit. */
      if (child_owned) {
        if (re_dir_lock_exclusive(child_owned) != 0) failures |= 1u << 12;
        else if (re_dir_unlock(child_owned) != 0) failures |= 1u << 13;
        if (re_dir_close(child_owned) != 0) failures |= 1u << 14;
        if (re_dir_destroy(child_owned) != 0) failures |= 1u << 15;
      }
      ssize_t result_written = write(worker_to_harness[1], &failures, sizeof(failures));
      if (result_written != (ssize_t)sizeof(failures)) failures |= 1u << 16;
      close(worker_to_harness[1]);
      _exit(failures == 0 ? 0 : 20);
    }

    close(worker_to_owner[1]);
    close(worker_to_harness[1]);
    char ready = 0;
    if (read_byte(worker_to_owner[0], &ready) != 0 || ready != 'R') _exit(14);
    close(worker_to_owner[0]);

    /* Deliberately exit without calling unlock/close: process teardown releases owner references. */
    _exit(0);
  }

  close(owner_to_worker[0]);
  close(owner_to_worker[1]);
  close(worker_to_owner[0]);
  close(worker_to_owner[1]);
  close(worker_to_harness[1]);

  int owner_status = 0;
  require(waitpid(owner, &owner_status, 0) == owner, "wait for lock-owning process exit");
  require(WIFEXITED(owner_status) && WEXITSTATUS(owner_status) == 0,
          "lock owner exits only after child-side inherited-capability checks");

  uint32_t failure_mask = 0;
  ssize_t result_bytes = read(worker_to_harness[0], &failure_mask, sizeof(failure_mask));
  if (result_bytes == (ssize_t)sizeof(failure_mask) && failure_mask != 0) {
    fprintf(stderr, "fork worker failure mask=0x%08x\n", failure_mask);
  }
  require(result_bytes == (ssize_t)sizeof(failure_mask) && failure_mask == 0,
          "fork child drops inherited descriptors and acquires after owner exits");
  char eof_probe = 0;
  require(read(worker_to_harness[0], &eof_probe, 1) == 0,
          "fork worker exits after reporting the result");
  close(worker_to_harness[0]);

  char file_path[512];
  int length = snprintf(file_path, sizeof(file_path), "%s/pinned.dat", root);
  require(length > 0 && (size_t)length < sizeof(file_path), "format fixture path");
  require(unlink(file_path) == 0, "remove pinned test file");
  require(rmdir(root) == 0, "remove empty temporary directory");

  puts("PASS: fork child rejects inherited capabilities, cannot unlock parent flock, drops duplicate descriptors, and does not pin lock after owner exit");
  return 0;
}
