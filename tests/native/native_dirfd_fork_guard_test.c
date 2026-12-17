#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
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

int main(void) {
  char root[] = "/tmp/re-native-fork-guard-XXXXXX";
  require(mkdtemp(root) != NULL, "create private temporary directory");

  re_dir *parent = NULL;
  re_dir *competitor = NULL;
  re_file *pinned_file = NULL;
  require(re_dir_open_trusted(root, &parent) == 0, "open parent directory capability");
  require(re_dir_open_trusted(root, &competitor) == 0, "open competing directory capability");
  require(re_dir_lock_exclusive(parent) == 0, "parent acquires directory-inode flock");
  require(re_dir_create_exclusive(parent, "pinned.dat", 0600, &pinned_file) == 0,
          "create a pinned file capability");

  pid_t child = fork();
  require(child >= 0, "fork child process");
  if (child == 0) {
    char byte = 0;
    size_t bytes_read = 0;
    int failures = 0;
    if (re_dir_assert_locked(parent) != ECHILD) failures++;
    if (re_dir_unlock(parent) != ECHILD) failures++;
    if (re_dir_sync(parent) != ECHILD) failures++;
    if (re_dir_close(parent) != ECHILD) failures++;
    if (re_dir_destroy(parent) != ECHILD) failures++;
    if (re_file_read(pinned_file, &byte, sizeof(byte), &bytes_read) != ECHILD) failures++;
    if (re_file_close(pinned_file) != ECHILD) failures++;
    if (re_file_destroy(pinned_file) != ECHILD) failures++;

    /* A child may create its own capability; it must still observe the parent's flock. */
    re_dir *child_owned = NULL;
    if (re_dir_open_trusted(root, &child_owned) != 0) failures++;
    else {
      if (re_dir_lock_exclusive(child_owned) != EBUSY) failures++;
      if (re_dir_close(child_owned) != 0) failures++;
      if (re_dir_destroy(child_owned) != 0) failures++;
    }
    _exit(failures == 0 ? 0 : 40 + failures);
  }

  int status = 0;
  require(waitpid(child, &status, 0) == child, "wait for fork child");
  require(WIFEXITED(status) && WEXITSTATUS(status) == 0,
          "fork-inherited directory and file capabilities reject child operations");
  require(re_dir_assert_locked(parent) == 0,
          "child cannot release or invalidate the parent's held flock");
  require(re_dir_lock_exclusive(competitor) == EBUSY,
          "independent process-shared lock remains held after child attempts");
  require(re_dir_unlock(parent) == 0, "parent releases its own lock");
  require(re_dir_lock_exclusive(competitor) == 0, "competitor acquires after parent unlock");
  require(re_dir_unlock(competitor) == 0, "competitor releases lock");

  require(re_file_close(pinned_file) == 0, "parent closes pinned file capability");
  require(re_file_destroy(pinned_file) == 0, "parent destroys pinned file capability");
  require(re_dir_unlink(parent, "pinned.dat") == 0, "remove pinned test file");
  require(re_dir_close(parent) == 0, "parent closes directory capability");
  require(re_dir_close(competitor) == 0, "parent closes competing capability");
  require(re_dir_destroy(parent) == 0, "parent destroys directory capability");
  require(re_dir_destroy(competitor) == 0, "parent destroys competing capability");
  require(rmdir(root) == 0, "remove empty temporary directory");
  puts("PASS: fork-inherited native capabilities fail closed and cannot unlock the parent flock");
  return 0;
}
