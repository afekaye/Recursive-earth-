#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef struct { re_dir *dir; unsigned successes; unsigned closed; pthread_mutex_t mutex; pthread_cond_t changed; int started; } race_args;

static void fail(const char *what, int code) {
  fprintf(stderr, "FAIL: %s: %s (%d)\n", what, strerror(code), code);
  exit(1);
}
static void check(int code, const char *what) { if (code) fail(what, code); }

static void *race_open_child(void *opaque) {
  race_args *args = opaque;
  for (;;) {
    re_dir *child = NULL;
    int rc = re_dir_open_child(args->dir, "sub", &child);
    if (rc == 0) {
      args->successes++;
      check(re_dir_close(child), "close raced child");
    } else if (rc == EBADF) {
      args->closed++;
      break;
    } else fail("open child during close", rc);
  }
  return NULL;
}

int main(void) {
  char root[] = "/tmp/re-native-cap-XXXXXX";
  if (!mkdtemp(root)) { perror("mkdtemp"); return 1; }
  char archive[256], displaced[256], attacker[256];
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
  if (exists_rc != EEXIST) fail("no-replace must preserve existing destination", exists_rc ? exists_rc : EIO);\n  check(re_dir_create_exclusive(dir, "replacement.tmp", 0600, &file), "create replacement file");\n  const char replacement[] = "replacement"; size_t replacement_written = 0;\n  check(re_file_write(file, replacement, sizeof(replacement) - 1, &replacement_written), "write replacement");\n  if (replacement_written != sizeof(replacement) - 1) fail("short replacement write", EIO);\n  check(re_file_sync(file), "sync replacement"); check(re_file_close(file), "close replacement"); check(re_file_destroy(file), "destroy replacement");\n  check(re_dir_publish(dir, "replacement.tmp", "published.dat", 0), "atomic replace publication");

  check(re_dir_open_read(dir, "published.dat", &file), "open published file");
  char buffer[64] = {0};
  size_t count = 0;
  check(re_file_read(file, buffer, sizeof(buffer), &count), "read published file");
  if (count != sizeof(payload) - 1 || memcmp(buffer, payload, count) != 0) fail("readback mismatch", EIO);
  check(re_file_close(file), "close read file");
  check(re_file_destroy(file), "destroy read file capability");

  char linkpath[300];
  snprintf(linkpath, sizeof(linkpath), "%s/link", archive);
  if (symlink("/etc/passwd", linkpath) != 0) { perror("symlink"); return 1; }
  int link_rc = re_dir_open_read(dir, "link", &file);
  if (link_rc != ELOOP && link_rc != EXDEV) fail("symlink leaf must be rejected", link_rc ? link_rc : EIO);

  if (rename(archive, displaced) || symlink(attacker, archive)) { perror("substitute parent"); return 1; }
  check(re_dir_create_exclusive(dir, "after-substitution.tmp", 0600, &file), "create via pinned directory after pathname substitution");
  check(re_file_close(file), "close after-substitution file");
  check(re_file_destroy(file), "destroy after-substitution file capability");
  check(re_dir_sync(dir), "directory fsync");

  race_args args = { .dir = dir, .successes = 0, .closed = 0, .started = 0 };\n  if (pthread_mutex_init(&args.mutex, NULL) || pthread_cond_init(&args.changed, NULL)) fail("initialize race barrier", EIO);
  pthread_t worker;
  int thread_rc = pthread_create(&worker, NULL, race_open_child, &args);
  if (thread_rc) fail("start close-race worker", thread_rc);
  usleep(1000);
  check(re_dir_unlink(dir, "link"), "unlink symlink leaf through pinned directory");
  check(re_dir_unlink(dir, "published.dat"), "unlink published file through pinned directory");
  check(re_dir_unlink(dir, "after-substitution.tmp"), "unlink post-substitution file through pinned directory");
  check(re_dir_close(dir), "close directory during operations");
  check(re_dir_destroy(dir), "destroy closed directory capability");
  if (pthread_join(worker, NULL) != 0) fail("join close-race worker", EIO);
  if (args.successes == 0) fail("race did not exercise any successful in-flight operations", EIO);

  rmdir((char[300]){0}); /* harmless ENOENT cleanup probe */
  unlink(linkpath);
  char cleanup_path[320];
  snprintf(cleanup_path, sizeof(cleanup_path), "%s/published.dat", displaced); unlink(cleanup_path);
  snprintf(cleanup_path, sizeof(cleanup_path), "%s/after-substitution.tmp", displaced); unlink(cleanup_path);
  snprintf(cleanup_path, sizeof(cleanup_path), "%s/sub", displaced); rmdir(cleanup_path);
  rmdir(displaced);\n  pthread_cond_destroy(&args.changed); pthread_mutex_destroy(&args.mutex);
  rmdir(attacker);
  rmdir(root);
  printf("PASS: trusted component walk, descriptor-relative create/read/publish/unlink/sync, no-replace, symlink rejection, parent-path substitution, and close-vs-operation lifecycle (%u completed opens)\n", args.successes);
  return 0;
}
