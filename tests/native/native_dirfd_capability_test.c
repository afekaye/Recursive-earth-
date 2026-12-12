#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

typedef struct { re_dir *dir; pthread_barrier_t *barrier; int result; } hold_args;

static void fail(const char *what, int code) {
  fprintf(stderr, "FAIL: %s: %s (%d)\n", what, strerror(code), code);
  exit(1);
}
static void check(int code, const char *what) { if (code) fail(what, code); }

static void *hold_active_operation(void *opaque) {
  hold_args *args = opaque;
  args->result = re_dir_test_hold(args->dir, args->barrier);
  return NULL;
}

int main(void) {
  char root[] = "/tmp/re-native-cap-XXXXXX";
  if (!mkdtemp(root)) { perror("mkdtemp"); return 1; }
  char archive[256], displaced[256], attacker[256], linkpath[300], cleanup[320];
  snprintf(archive, sizeof(archive), "%s/archive", root);
  snprintf(displaced, sizeof(displaced), "%s/displaced", root);
  snprintf(attacker, sizeof(attacker), "%s/attacker", root);
  if (mkdir(archive, 0700) || mkdir(attacker, 0700)) { perror("mkdir"); return 1; }

  re_dir *dir = NULL;
  check(re_dir_open_trusted(archive, &dir), "open trusted directory");
  check(re_dir_mkdir(dir, "sub", 0700), "mkdir child");
  re_dir *invalid_child = NULL;
  int traversal_rc = re_dir_open_child(dir, "../attacker", &invalid_child);
  if (traversal_rc != EINVAL) fail("multi-component traversal name must be rejected", traversal_rc ? traversal_rc : EIO);

  re_file *file = NULL;
  check(re_dir_create_exclusive(dir, "stage.tmp", 0600, &file), "exclusive create");
  const char payload[] = "descriptor-pinned";
  size_t written = 0;
  check(re_file_write(file, payload, sizeof(payload) - 1, &written), "write staged");
  if (written != sizeof(payload) - 1) fail("short write", EIO);
  check(re_file_sync(file), "sync staged file");
  check(re_file_close(file), "close staged file");
  check(re_file_destroy(file), "destroy staged file capability");

  check(re_dir_publish(dir, "stage.tmp", "published.dat", 1), "publish no replace");
  int exists_rc = re_dir_publish(dir, "published.dat", "published.dat", 1);
  if (exists_rc != EEXIST) fail("no-replace must preserve existing destination", exists_rc ? exists_rc : EIO);

  check(re_dir_create_exclusive(dir, "replacement.tmp", 0600, &file), "create replacement file");
  const char replacement[] = "replacement";
  size_t replacement_written = 0;
  check(re_file_write(file, replacement, sizeof(replacement) - 1, &replacement_written), "write replacement");
  if (replacement_written != sizeof(replacement) - 1) fail("short replacement write", EIO);
  check(re_file_sync(file), "sync replacement");
  check(re_file_close(file), "close replacement");
  check(re_file_destroy(file), "destroy replacement");
  check(re_dir_publish(dir, "replacement.tmp", "published.dat", 0), "atomic replace publication");

  char **listed = NULL; size_t listed_count = 0;\n  check(re_dir_list(dir, &listed, &listed_count), "descriptor-backed directory listing");\n  int saw_published = 0, saw_sub = 0;\n  for (size_t i = 0; i < listed_count; ++i) { if (!strcmp(listed[i], "published.dat")) saw_published = 1; if (!strcmp(listed[i], "sub")) saw_sub = 1; }\n  re_dir_list_free(listed, listed_count);\n  if (!saw_published || !saw_sub) fail("directory listing omitted expected entries", EIO);\n\n  check(re_dir_open_read(dir, "published.dat", &file), "open published file");
  char buffer[64] = {0};
  size_t count = 0;
  check(re_file_read(file, buffer, sizeof(buffer), &count), "read published file");
  if (count != sizeof(replacement) - 1 || memcmp(buffer, replacement, count) != 0) fail("readback mismatch", EIO);
  check(re_file_close(file), "close read file");
  check(re_file_destroy(file), "destroy read file capability");

  snprintf(linkpath, sizeof(linkpath), "%s/link", archive);
  if (symlink("/etc/passwd", linkpath) != 0) { perror("symlink"); return 1; }
  int link_rc = re_dir_open_read(dir, "link", &file);
  if (link_rc != ELOOP && link_rc != EXDEV) fail("symlink leaf must be rejected", link_rc ? link_rc : EIO);

  if (rename(archive, displaced) || symlink(attacker, archive)) { perror("substitute parent"); return 1; }
  check(re_dir_create_exclusive(dir, "after-substitution.tmp", 0600, &file), "create via pinned directory after pathname substitution");
  check(re_file_close(file), "close after-substitution file");
  check(re_file_destroy(file), "destroy after-substitution file capability");
  check(re_dir_sync(dir), "directory fsync");

  pthread_barrier_t barrier;
  int rc = pthread_barrier_init(&barrier, NULL, 2);
  if (rc) fail("initialize close-race barrier", rc);
  hold_args args = { .dir = dir, .barrier = &barrier, .result = 0 };
  pthread_t worker;
  rc = pthread_create(&worker, NULL, hold_active_operation, &args);
  if (rc) fail("start in-flight operation", rc);
  int barrier_rc = pthread_barrier_wait(&barrier);
  if (barrier_rc != 0 && barrier_rc != PTHREAD_BARRIER_SERIAL_THREAD) fail("wait for active operation", barrier_rc);

  struct timespec before_close, after_close;
  clock_gettime(CLOCK_MONOTONIC, &before_close);
  check(re_dir_close(dir), "close directory while operation is in flight");
  clock_gettime(CLOCK_MONOTONIC, &after_close);
  if (pthread_join(worker, NULL) != 0) fail("join in-flight operation", EIO);
  if (args.result != 0) fail("in-flight operation result", args.result);
  long elapsed_ms = (after_close.tv_sec - before_close.tv_sec) * 1000L +
                    (after_close.tv_nsec - before_close.tv_nsec) / 1000000L;
  if (elapsed_ms < 70) fail("close did not wait for the active operation", EIO);
  re_dir *closed_child = NULL;
  int closed_rc = re_dir_open_child(dir, "sub", &closed_child);
  if (closed_rc != EBADF) fail("closed capability must reject new operations", closed_rc ? closed_rc : EIO);
  check(re_dir_destroy(dir), "destroy closed directory capability");
  pthread_barrier_destroy(&barrier);

  snprintf(cleanup, sizeof(cleanup), "%s/link", displaced); unlink(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/published.dat", displaced); unlink(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/after-substitution.tmp", displaced); unlink(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/sub", displaced); rmdir(cleanup);
  unlink(archive); /* remove the attacker-controlled symlink at the original pathname */
  if (rmdir(displaced) || rmdir(attacker) || rmdir(root)) { perror("cleanup test tree"); return 1; }
  printf("PASS: trusted component walk, descriptor-relative create/read/publish/unlink/sync, no-replace and replace, symlink rejection, parent-path substitution, and close-vs-operation lifecycle (close waited %ld ms for the active operation)\n", elapsed_ms);
  return 0;
}
