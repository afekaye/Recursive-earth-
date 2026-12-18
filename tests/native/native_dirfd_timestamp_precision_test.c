#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static void require(int condition, const char *message) {
  if (!condition) {
    fprintf(stderr, "FAIL: %s\n", message);
    exit(1);
  }
}

int main(void) {
  char root[] = "/tmp/re-native-timestamp-XXXXXX";
  require(mkdtemp(root) != NULL, "create private temporary directory");
  char file_path[512];
  require(snprintf(file_path, sizeof(file_path), "%s/identity.dat", root) > 0,
          "construct test file path");

  int fd = open(file_path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  require(fd >= 0, "create identity test file");
  require(write(fd, "x", 1) == 1, "write identity test file");
  require(fsync(fd) == 0, "sync identity test file");
  require(close(fd) == 0, "close identity test file");

  re_dir *directory = NULL;
  re_file *file = NULL;
  require(re_dir_open_trusted(root, &directory) == 0, "open pinned test directory");
  require(re_dir_open_read(directory, "identity.dat", &file) == 0, "open pinned identity file");

  struct timespec times[2];
  require(clock_gettime(CLOCK_REALTIME, &times[0]) == 0, "read current time");
  times[1].tv_sec = times[0].tv_sec;
  times[1].tv_nsec = 123456789L;
  require(utimensat(AT_FDCWD, file_path, times, 0) == 0, "set baseline nanosecond timestamp");

  struct stat before;
  require(stat(file_path, &before) == 0, "read baseline file identity");
  re_entry_identity expected = {
    .dev = (uint64_t)before.st_dev,
    .ino = (uint64_t)before.st_ino,
    .size = (int64_t)before.st_size,
    .mode = (uint32_t)before.st_mode,
    .mtime_sec = (int64_t)before.st_mtim.tv_sec,
    .mtime_nsec = (uint32_t)before.st_mtim.tv_nsec,
    .ctime_sec = (int64_t)before.st_ctim.tv_sec,
    .ctime_nsec = (uint32_t)before.st_ctim.tv_nsec
  };
  require(re_file_assert_identity(file, &expected) == 0, "exact baseline identity matches");

  times[1].tv_nsec += 1;
  require(utimensat(AT_FDCWD, file_path, times, 0) == 0, "advance mtime by one nanosecond");
  struct stat after;
  require(stat(file_path, &after) == 0, "read changed file identity");
  require(after.st_mtim.tv_sec == before.st_mtim.tv_sec &&
          after.st_mtim.tv_nsec == before.st_mtim.tv_nsec + 1,
          "filesystem preserves the one-nanosecond mtime change");
  double before_milliseconds = (double)before.st_mtim.tv_sec * 1000.0 +
                               (double)before.st_mtim.tv_nsec / 1000000.0;
  double after_milliseconds = (double)after.st_mtim.tv_sec * 1000.0 +
                              (double)after.st_mtim.tv_nsec / 1000000.0;
  require(before_milliseconds == after_milliseconds,
          "regression input must demonstrate the former millisecond-double precision collision");
  expected.ctime_sec = (int64_t)after.st_ctim.tv_sec;
  expected.ctime_nsec = (uint32_t)after.st_ctim.tv_nsec;
  require(re_file_assert_identity(file, &expected) == ESTALE,
          "one-nanosecond timestamp change invalidates the pinned identity");

  require(re_file_close(file) == 0, "close pinned file");
  require(re_file_destroy(file) == 0, "destroy pinned file capability");
  require(re_dir_close(directory) == 0, "close pinned directory");
  require(re_dir_destroy(directory) == 0, "destroy pinned directory capability");
  require(unlink(file_path) == 0, "remove test file");
  require(rmdir(root) == 0, "remove test directory");
  puts("PASS: one-nanosecond mtime changes are detected by exact descriptor identity");
  return 0;
}
