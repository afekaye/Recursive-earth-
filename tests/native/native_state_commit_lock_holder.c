#define _POSIX_C_SOURCE 200809L
#include "native_state_commit_lock.h"
#include <errno.h>
#include <limits.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int parse_wait(const char *value, unsigned *out) {
  if (!value || !*value) return EINVAL;
  char *end = NULL;
  errno = 0;
  unsigned long parsed = strtoul(value, &end, 10);
  if (errno || !end || *end || parsed > 30000UL) return EINVAL;
  *out = (unsigned)parsed;
  return 0;
}

int main(int argc, char **argv) {
  unsigned wait_ms = 2500U;
  if (argc > 2 || (argc == 2 && parse_wait(argv[1], &wait_ms) != 0)) {
    fprintf(stderr, "invalid_lock_wait_ms\n");
    return 64;
  }

  re_state_lock *lock = NULL;
  int rc = re_state_lock_acquire(3, wait_ms, &lock);
  if (rc != 0) {
    fprintf(stderr, "native_state_lock_acquire:%s:%d\n", strerror(rc), rc);
    return rc == ETIMEDOUT ? 75 : 70;
  }

  uint64_t generation = 0;
  rc = re_state_lock_validate(lock, &generation);
  if (rc != 0) {
    fprintf(stderr, "native_state_lock_initial_validation:%s:%d\n", strerror(rc), rc);
    (void)re_state_lock_release(lock);
    return 70;
  }

  if (printf("READY %llu\n", (unsigned long long)generation) < 0 || fflush(stdout) != 0) {
    (void)re_state_lock_release(lock);
    return 74;
  }

  int exit_code = 0;
  for (;;) {
    unsigned char command = 0;
    ssize_t count = read(STDIN_FILENO, &command, 1);
    if (count == 0) break;
    if (count < 0) {
      if (errno == EINTR) continue;
      exit_code = 74;
      break;
    }
    if (command != 'V') {
      fprintf(stderr, "native_state_lock_unknown_command:%u\n", (unsigned)command);
      exit_code = 64;
      break;
    }
    generation = 0;
    rc = re_state_lock_validate(lock, &generation);
    if (rc != 0) {
      fprintf(stdout, "INVALID %d\n", rc);
      (void)fflush(stdout);
      exit_code = 70;
      break;
    }
    if (printf("VALID %llu\n", (unsigned long long)generation) < 0 || fflush(stdout) != 0) {
      exit_code = 74;
      break;
    }
  }

  rc = re_state_lock_release(lock);
  if (rc != 0) {
    fprintf(stderr, "native_state_lock_release:%s:%d\n", strerror(rc), rc);
    return 70;
  }
  return exit_code;
}
