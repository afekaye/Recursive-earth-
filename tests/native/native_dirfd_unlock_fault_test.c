#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static void require(int condition, const char *message) {
  if (!condition) {
    fprintf(stderr, "FAIL: %s\n", message);
    exit(1);
  }
}

int main(void) {
  char root[] = "/tmp/re-native-unlock-fault-XXXXXX";
  require(mkdtemp(root) != NULL, "create private temporary directory");

  re_dir *first = NULL;
  re_dir *second = NULL;
  int rc = re_dir_open_trusted(root, &first);
  require(rc == 0, "open first pinned directory");
  rc = re_dir_open_trusted(root, &second);
  require(rc == 0, "open second pinned directory");

  rc = re_dir_lock_exclusive(first);
  require(rc == 0, "first capability acquires directory-inode flock");

  rc = re_dir_test_fail_next_unlock(first, EIO);
  require(rc == 0, "arm one-shot LOCK_UN failure");

  rc = re_dir_unlock(first);
  require(rc == EIO, "injected LOCK_UN failure is reported truthfully");
  rc = re_dir_assert_locked(first);
  require(rc == 0, "failed unlock retains descriptor and held-lock state");

  rc = re_dir_lock_exclusive(second);
  require(rc == EBUSY, "independent capability remains excluded after failed unlock");

  rc = re_dir_unlock(first);
  require(rc == 0, "retry releases the retained kernel lock");
  rc = re_dir_assert_locked(first);
  require(rc == ENOLCK, "successful unlock clears held-lock state");

  rc = re_dir_lock_exclusive(second);
  require(rc == 0, "second capability acquires lock after successful retry");
  rc = re_dir_unlock(second);
  require(rc == 0, "second capability releases lock");

  require(re_dir_close(first) == 0, "close first capability");
  require(re_dir_close(second) == 0, "close second capability");
  require(re_dir_destroy(first) == 0, "destroy first capability");
  require(re_dir_destroy(second) == 0, "destroy second capability");
  require(rmdir(root) == 0, "remove temporary directory");

  puts("PASS: injected flock unlock failure retains the descriptor and kernel lock until successful retry");
  return 0;
}
