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
static void require(int error, const char *what) { if (error) die(what, error); }

static void write_file(re_dir *dir, const char *name, const char *bytes) {
  re_file *file = NULL;
  require(re_dir_create_exclusive(dir, name, 0600, &file), "create file");
  size_t written = 0, length = strlen(bytes);
  require(re_file_write(file, bytes, length, &written), "write file");
  if (written != length) die("short write", EIO);
  require(re_file_sync(file), "sync file");
  require(re_file_close(file), "close file");
  require(re_file_destroy(file), "destroy file handle");
  require(re_dir_sync(dir), "sync file parent");
}

static void verify_file(re_dir *dir, const char *name, const char *expected) {
  re_file *file = NULL;
  require(re_dir_open_read(dir, name, &file), "open file for verification");
  char bytes[256] = {0};
  size_t count = 0, expected_length = strlen(expected);
  require(re_file_read(file, bytes, sizeof(bytes), &count), "read file for verification");
  if (count != expected_length || memcmp(bytes, expected, count) != 0) die("file content mismatch", EIO);
  require(re_file_close(file), "close verified file");
  require(re_file_destroy(file), "destroy verified file handle");
}

static re_dir *open_quarantine(re_dir *root) {
  require(re_dir_mkdir(root, "quarantine", 0700), "create quarantine directory");
  re_dir *quarantine = NULL;
  require(re_dir_open_child(root, "quarantine", &quarantine), "open quarantine directory");
  require(re_dir_assert_private(quarantine), "assert private quarantine directory");
  return quarantine;
}

static re_dir *open_existing_quarantine(re_dir *root) {
  re_dir *quarantine = NULL;
  require(re_dir_open_child(root, "quarantine", &quarantine), "open existing quarantine directory");
  require(re_dir_assert_private(quarantine), "assert private quarantine directory");
  return quarantine;
}

static void close_dir(re_dir *dir) {
  if (!dir) return;
  require(re_dir_close(dir), "close directory capability");
  require(re_dir_destroy(dir), "destroy directory capability");
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: %s TRUSTED_ARCHIVE_DIR seed|crash-stage|recover|cleanup|quarantine-crash|restore-no-collision|restore-collision\n", argv[0]);
    return 2;
  }
  re_dir *dir = NULL;
  require(re_dir_open_trusted(argv[1], &dir), "open service-owned trusted archive");
  require(re_dir_assert_private(dir), "assert private archive root");
  const char *mode = argv[2];

  if (strcmp(mode, "seed") == 0) {
    write_file(dir, "candidate.dat", "service-owned-original");
  } else if (strcmp(mode, "crash-stage") == 0) {
    write_file(dir, ".stage-crash-recovery.tmp", "durable-stage-retained-after-process-crash");
    _Exit(73);
  } else if (strcmp(mode, "recover") == 0) {
    re_file *file = NULL;
    require(re_dir_open_read(dir, ".stage-crash-recovery.tmp", &file), "find crash-left stage after restart");
    require(re_file_close(file), "close crash-left stage");
    require(re_file_destroy(file), "destroy crash-left stage handle");
  } else if (strcmp(mode, "cleanup") == 0) {
    verify_file(dir, "candidate.dat", "service-owned-original");
    require(re_dir_unlink(dir, "candidate.dat"), "service-UID cleanup of candidate");
    require(re_dir_sync(dir), "sync cleanup directory");
  } else if (strcmp(mode, "quarantine-crash") == 0) {
    re_dir *quarantine = open_quarantine(dir);
    write_file(dir, "candidate.dat", "quarantined-original");
    require(re_dir_publish_between(dir, "candidate.dat", quarantine, "candidate.dat", 1), "move candidate into quarantine without replacement");
    require(re_dir_sync(dir), "sync archive after quarantine move");
    require(re_dir_sync(quarantine), "sync quarantine after move");
    /* Abrupt process death after the durable move and before recovery bookkeeping. */
    _Exit(74);
  } else if (strcmp(mode, "restore-no-collision") == 0) {
    re_dir *quarantine = open_existing_quarantine(dir);
    require(re_dir_publish_between(quarantine, "candidate.dat", dir, "candidate.dat", 1), "restore quarantined candidate without replacement");
    require(re_dir_sync(quarantine), "sync quarantine after restoration");
    require(re_dir_sync(dir), "sync archive after restoration");
    verify_file(dir, "candidate.dat", "quarantined-original");
  } else if (strcmp(mode, "restore-collision") == 0) {
    re_dir *quarantine = open_existing_quarantine(dir);
    write_file(dir, "candidate.dat", "replacement-created-after-crash");
    int rc = re_dir_publish_between(quarantine, "candidate.dat", dir, "candidate.dat", 1);
    if (rc != EEXIST) die("restore collision must return EEXIST and preserve both names", rc ? rc : EIO);
    verify_file(dir, "candidate.dat", "replacement-created-after-crash");
    verify_file(quarantine, "candidate.dat", "quarantined-original");
    require(re_dir_sync(dir), "sync archive after unresolved restore collision");
    require(re_dir_sync(quarantine), "sync quarantine after unresolved restore collision");
  } else {
    fprintf(stderr, "unknown mode: %s\n", mode);
    return 2;
  }

  close_dir(dir);
  puts("PASS: service-UID descriptor operation");
  return 0;
}
