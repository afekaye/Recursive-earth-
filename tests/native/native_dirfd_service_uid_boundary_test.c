#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void die(const char *what, int error) {
  fprintf(stderr, "FAIL: %s: %s (%d)\n", what, strerror(error), error);
  exit(1);
}

static void require(int error, const char *what) {
  if (error) die(what, error);
}

static int contains(char **names, size_t count, const char *wanted) {
  for (size_t i = 0; i < count; ++i) if (strcmp(names[i], wanted) == 0) return 1;
  return 0;
}

static void verify_candidate(re_dir *dir) {
  re_file *file = NULL;
  require(re_dir_open_read(dir, "candidate.dat", &file), "open original candidate after adversarial attempts");
  char bytes[64] = {0};
  size_t read_count = 0;
  require(re_file_read(file, bytes, sizeof(bytes), &read_count), "read original candidate after adversarial attempts");
  const char expected[] = "service-owned-original";
  if (read_count != sizeof(expected) - 1 || memcmp(bytes, expected, read_count) != 0) die("candidate identity/content changed", EIO);
  require(re_file_close(file), "close original candidate");
  require(re_file_destroy(file), "destroy original candidate");
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: %s TRUSTED_ARCHIVE_DIR seed|crash-stage|recover|cleanup\n", argv[0]);
    return 2;
  }

  re_dir *dir = NULL;
  require(re_dir_open_trusted(argv[1], &dir), "open service-owned trusted archive");
  const char *mode = argv[2];

  if (strcmp(mode, "seed") == 0) {
    re_file *file = NULL;
    require(re_dir_create_exclusive(dir, "candidate.dat", 0600, &file), "create cleanup candidate");
    const char bytes[] = "service-owned-original";
    size_t written = 0;
    require(re_file_write(file, bytes, sizeof(bytes) - 1, &written), "write cleanup candidate");
    if (written != sizeof(bytes) - 1) die("short candidate write", EIO);
    require(re_file_sync(file), "sync cleanup candidate");
    require(re_file_close(file), "close cleanup candidate");
    require(re_file_destroy(file), "destroy cleanup candidate");
    require(re_dir_sync(dir), "sync candidate directory");
  } else if (strcmp(mode, "crash-stage") == 0) {
    re_file *file = NULL;
    require(re_dir_create_exclusive(dir, ".stage-crash-recovery.tmp", 0600, &file), "create crash-stage candidate");
    const char bytes[] = "durable-stage-retained-after-process-crash";
    size_t written = 0;
    require(re_file_write(file, bytes, sizeof(bytes) - 1, &written), "write crash-stage candidate");
    if (written != sizeof(bytes) - 1) die("short crash-stage write", EIO);
    require(re_file_sync(file), "sync crash-stage candidate");
    require(re_file_close(file), "close crash-stage candidate");
    require(re_file_destroy(file), "destroy crash-stage candidate");
    require(re_dir_sync(dir), "sync crash-stage directory");
    /* Simulate abrupt process death after durable staging, before publication. */
    _Exit(73);
  } else if (strcmp(mode, "recover") == 0) {
    verify_candidate(dir);
    char **names = NULL;
    size_t count = 0;
    require(re_dir_list(dir, &names, &count), "inventory service-owned directory after restart");
    int retained = contains(names, count, ".stage-crash-recovery.tmp");
    re_dir_list_free(names, count);
    if (!retained) die("crash-left stage must be retained for owner review", ENOENT);
  } else if (strcmp(mode, "cleanup") == 0) {
    verify_candidate(dir);
    require(re_dir_unlink(dir, "candidate.dat"), "service-UID cleanup of candidate");
    require(re_dir_sync(dir), "sync cleanup directory");
  } else {
    fprintf(stderr, "unknown mode: %s\n", mode);
    return 2;
  }

  require(re_dir_close(dir), "close service archive capability");
  require(re_dir_destroy(dir), "destroy service archive capability");
  puts("PASS: service-UID descriptor operation");
  return 0;
}
