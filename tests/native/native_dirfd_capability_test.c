#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef struct {
  re_dir *dir;
  pthread_mutex_t mutex;
  pthread_cond_t changed;
  unsigned successes;
  unsigned closed;
  int started;
  int thread_error;
} race_args;

static void fail(const char *what, int code) {
  fprintf(stderr, "FAIL: %s: %s (%d)\\n", what, strerror(code), code);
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
      rc = re_dir_close(child);
      if (!rc) rc = re_dir_destroy(child);
      if (rc) { args->thread_error = rc; break; }
      pthread_mutex_lock(&args->mutex);
      args->started = 1;
      pthread_cond_broadcast(&args->changed);
      pthread_mutex_unlock(&args->mutex);
    } else if (rc == EBADF) {
      args->closed++;
      break;
    } else {
      args->thread_error = rc;
      break;
    }
  }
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

  check(re_dir_open_read(dir, "published.dat", &file), "open published file");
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

  race_args args = { .dir = dir, .successes = 0, .closed = 0, .started = 0, .thread_error = 0 };
  int rc = pthread_mutex_init(&args.mutex, NULL);
  if (rc) fail("initialize race mutex", rc);
  rc = pthread_cond_init(&args.changed, NULL);
  if (rc) fail("initialize race condition", rc);
  pthread_t worker;
  rc = pthread_create(&worker, NULL, race_open_child, &args);
  if (rc) fail("start close-race worker", rc);

  pthread_mutex_lock(&args.mutex);
  while (!args.started) pthread_cond_wait(&args.changed, &args.mutex);
  pthread_mutex_unlock(&args.mutex);

  check(re_dir_unlink(dir, "link"), "unlink symlink leaf through pinned directory");
  check(re_dir_unlink(dir, "published.dat"), "unlink published file through pinned directory");
  check(re_dir_unlink(dir, "after-substitution.tmp"), "unlink post-substitution file through pinned directory");
  check(re_dir_close(dir), "close directory during operations");
  if (pthread_join(worker, NULL) != 0) fail("join close-race worker", EIO);
  if (args.thread_error) fail("close-race worker", args.thread_error);
  if (args.successes == 0 || args.closed != 1) fail("close race did not finish with rejected post-close operation", EIO);
  check(re_dir_destroy(dir), "destroy closed directory capability");

  snprintf(cleanup, sizeof(cleanup), "%s/link", displaced); unlink(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/published.dat", displaced); unlink(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/after-substitution.tmp", displaced); unlink(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/sub", displaced); rmdir(cleanup);
  if (rmdir(displaced) || rmdir(attacker) || rmdir(root)) { perror("cleanup test tree"); return 1; }
  pthread_cond_destroy(&args.changed);
  pthread_mutex_destroy(&args.mutex);
  printf("PASS: trusted component walk, descriptor-relative create/read/publish/unlink/sync, no-replace and replace, symlink rejection, parent-path substitution, and close-vs-operation lifecycle (%u completed opens)\\n", args.successes);
  return 0;
}
