#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <fcntl.h>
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


typedef struct { re_dir *dir; pthread_barrier_t *barrier; int worker_id; int result; } race_args;

static void *enumerate_and_mutate(void *opaque) {
  race_args *args = opaque;
  int br = pthread_barrier_wait(args->barrier);
  if (br != 0 && br != PTHREAD_BARRIER_SERIAL_THREAD) { args->result = br; return NULL; }
  for (int i = 0; i < 120; ++i) {
    char name[80];
    snprintf(name, sizeof(name), "race-%d-%d.tmp", args->worker_id, i);
    re_file *file = NULL;
    int rc = re_dir_create_exclusive(args->dir, name, 0600, &file);
    if (rc) { args->result = rc; return NULL; }
    rc = re_file_close(file);
    if (!rc) rc = re_file_destroy(file);
    if (rc) { args->result = rc; return NULL; }
    char **names = NULL; size_t count = 0;
    rc = re_dir_list(args->dir, &names, &count);
    if (rc) { args->result = rc; return NULL; }
    for (size_t n = 0; n < count; ++n) {
      if (!names[n] || !names[n][0] || strchr(names[n], '/')) {
        re_dir_list_free(names, count); args->result = EIO; return NULL;
      }
    }
    re_dir_list_free(names, count);
    rc = re_dir_unlink(args->dir, name);
    if (rc) { args->result = rc; return NULL; }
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
  check(re_dir_mkdir(dir, "quarantine", 0700), "create private cleanup quarantine");
  re_dir *quarantine_dir = NULL;
  check(re_dir_open_child(dir, "quarantine", &quarantine_dir), "open private cleanup quarantine");
  check(re_dir_assert_private(quarantine_dir), "assert cleanup quarantine is service-private");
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

  char **listed = NULL; size_t listed_count = 0;
  check(re_dir_list(dir, &listed, &listed_count), "descriptor-backed directory listing");
  int saw_published = 0, saw_sub = 0;
  for (size_t i = 0; i < listed_count; ++i) { if (!strcmp(listed[i], "published.dat")) saw_published = 1; if (!strcmp(listed[i], "sub")) saw_sub = 1; }
  re_dir_list_free(listed, listed_count);
  if (!saw_published || !saw_sub) fail("directory listing omitted expected entries", EIO);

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

  /* Demonstrate the exact limit of basename unlink: after a name is inspected,
     another same-UID actor can replace it and unlink(name) removes the replacement. */
  char identity_path[300], identity_saved[300];
  /* First exercise the positive path: pin, quarantine, verify, sync, then
     remove only inside the broker-owned private quarantine namespace. */
  re_file *safe_identity = NULL;
  check(re_dir_create_exclusive(dir, "cleanup-safe.tmp", 0600, &file), "create cleanup candidate");
  check(re_file_close(file), "close cleanup candidate");
  check(re_file_destroy(file), "destroy cleanup candidate");
  check(re_dir_open_read(dir, "cleanup-safe.tmp", &safe_identity), "pin cleanup candidate");
  check(re_dir_publish_file_between(dir, "cleanup-safe.tmp", safe_identity,
                                    quarantine_dir, "cleanup-safe.quarantine", 1),
        "move verified cleanup candidate into quarantine");
  check(re_dir_assert_file_identity(quarantine_dir, "cleanup-safe.quarantine", safe_identity),
        "verify quarantined candidate identity");
  check(re_dir_sync(dir), "sync source quarantine rename");
  check(re_dir_sync(quarantine_dir), "sync quarantine rename");
  check(re_dir_unlink(quarantine_dir, "cleanup-safe.quarantine"),
        "delete verified object inside exclusive quarantine namespace");
  check(re_dir_sync(quarantine_dir), "sync quarantine deletion");
  check(re_file_close(safe_identity), "close safe cleanup identity");
  check(re_file_destroy(safe_identity), "destroy safe cleanup identity");

  /* Deterministically replace the tombstone after rename but before its identity check.
     The pinned original must be preserved under the displaced name and the
     replacement must be restored to the requested basename. */
  const char pinned_race_payload[] = "original-pinned-inode";
  const char pinned_race_replacement[] = "replacement-after-rename";
  check(re_dir_create_exclusive(dir, "cleanup-pinned-race.tmp", 0600, &file),
        "create post-rename pinned race candidate");
  size_t pinned_race_written = 0;
  check(re_file_write(file, pinned_race_payload, sizeof(pinned_race_payload) - 1, &pinned_race_written),
        "write post-rename pinned race candidate");
  if (pinned_race_written != sizeof(pinned_race_payload) - 1) fail("short post-rename pinned race write", EIO);
  check(re_file_sync(file), "sync post-rename pinned race candidate");
  check(re_file_close(file), "close post-rename pinned race candidate");
  check(re_file_destroy(file), "destroy post-rename pinned race candidate");
  re_file *pinned_race_identity = NULL;
  check(re_dir_open_read(dir, "cleanup-pinned-race.tmp", &pinned_race_identity),
        "pin post-rename race candidate");
  check(re_dir_lock_exclusive(dir), "lock pinned deletion namespace");
  check(re_dir_test_swap_pinned_tombstone_after_rename(dir), "arm deterministic tombstone substitution");
  re_pinned_remove_outcome pinned_race_outcome = RE_PINNED_UNCERTAIN;
  check(re_dir_unlink_pinned(dir, "cleanup-pinned-race.tmp", pinned_race_identity, &pinned_race_outcome),
        "run post-rename pinned deletion race");
  if (pinned_race_outcome != RE_PINNED_STALE) fail("post-rename replacement must return stale", EIO);
  check(re_dir_unlock(dir), "unlock post-rename pinned deletion namespace");

  re_file *race_replacement_read = NULL;
  check(re_dir_open_read(dir, "cleanup-pinned-race.tmp", &race_replacement_read),
        "open replacement restored to requested basename");
  char race_buffer[64] = {0}; size_t race_count = 0;
  check(re_file_read(race_replacement_read, race_buffer, sizeof(race_buffer), &race_count),
        "read restored replacement");
  if (race_count != sizeof(pinned_race_replacement) - 1 ||
      memcmp(race_buffer, pinned_race_replacement, race_count) != 0) {
    fail("replacement must remain at requested basename after tombstone mismatch", EIO);
  }
  check(re_file_close(race_replacement_read), "close restored replacement");
  check(re_file_destroy(race_replacement_read), "destroy restored replacement");
  re_file *race_original_read = NULL;
  check(re_dir_open_read(dir, ".re-pinned-test-displaced", &race_original_read),
        "open preserved original inode after tombstone mismatch");
  memset(race_buffer, 0, sizeof(race_buffer)); race_count = 0;
  check(re_file_read(race_original_read, race_buffer, sizeof(race_buffer), &race_count),
        "read preserved original inode");
  if (race_count != sizeof(pinned_race_payload) - 1 ||
      memcmp(race_buffer, pinned_race_payload, race_count) != 0) {
    fail("original pinned inode must be preserved after tombstone mismatch", EIO);
  }
  check(re_file_close(race_original_read), "close preserved original inode");
  check(re_file_destroy(race_original_read), "destroy preserved original inode");
  check(re_file_close(pinned_race_identity), "close post-rename pinned identity");
  check(re_file_destroy(pinned_race_identity), "destroy post-rename pinned identity");
  check(re_dir_lock_exclusive(dir), "relock pinned deletion namespace for cleanup");
  re_file *race_replacement_pin = NULL;
  re_file *race_original_pin = NULL;
  check(re_dir_open_read(dir, "cleanup-pinned-race.tmp", &race_replacement_pin), "pin test replacement");
  check(re_dir_open_read(dir, ".re-pinned-test-displaced", &race_original_pin), "pin preserved original");
  re_pinned_remove_outcome cleanup_outcome = RE_PINNED_UNCERTAIN;
  check(re_dir_unlink_pinned(dir, "cleanup-pinned-race.tmp", race_replacement_pin, &cleanup_outcome),
        "remove test replacement by identity");
  if (cleanup_outcome != RE_PINNED_REMOVED) fail("test replacement cleanup outcome", EIO);
  check(re_dir_unlink_pinned(dir, ".re-pinned-test-displaced", race_original_pin, &cleanup_outcome),
        "remove preserved original by identity");
  if (cleanup_outcome != RE_PINNED_REMOVED) fail("preserved original cleanup outcome", EIO);
  check(re_file_close(race_replacement_pin), "close test replacement pin");
  check(re_file_destroy(race_replacement_pin), "destroy test replacement pin");
  check(re_file_close(race_original_pin), "close preserved original pin");
  check(re_file_destroy(race_original_pin), "destroy preserved original pin");
  check(re_dir_unlock(dir), "unlock after pinned race cleanup");

  /* Inject a source-name replacement after identity validation but before
     renameat2. The foreign occupant must be restored with NOREPLACE, while the
     previously pinned inode remains preserved at the displaced test name. */
  const char pre_move_original[] = "original-before-rename-race";
  const char pre_move_replacement[] = "replacement-before-rename";
  check(re_dir_create_exclusive(dir, "cleanup-pre-rename-race.tmp", 0600, &file),
        "create pre-rename race candidate");
  size_t pre_move_written = 0;
  check(re_file_write(file, pre_move_original, sizeof(pre_move_original) - 1, &pre_move_written),
        "write pre-rename race candidate");
  if (pre_move_written != sizeof(pre_move_original) - 1) fail("short pre-rename candidate write", EIO);
  check(re_file_sync(file), "sync pre-rename race candidate");
  check(re_file_close(file), "close pre-rename race candidate");
  check(re_file_destroy(file), "destroy pre-rename race candidate");
  re_file *pre_move_identity = NULL;
  check(re_dir_open_read(dir, "cleanup-pre-rename-race.tmp", &pre_move_identity),
        "pin pre-rename race candidate");
  check(re_dir_lock_exclusive(dir), "lock pre-rename race namespace");
  check(re_dir_test_swap_pinned_source_before_move(dir), "arm source substitution before rename");
  re_pinned_move_outcome pre_move_outcome = RE_PINNED_MOVE_UNCERTAIN;
  check(re_dir_move_pinned_to_tombstone(dir, "cleanup-pre-rename-race.tmp",
        ".re-tombstone-pre-rename-race", pre_move_identity, &pre_move_outcome),
        "execute pinned source check-to-rename substitution");
  if (pre_move_outcome != RE_PINNED_MOVE_STALE) {
    fail("foreign source replacement must be restored and reported stale", EIO);
  }
  check(re_dir_unlock(dir), "unlock pre-rename race namespace");
  re_file *pre_move_read = NULL;
  check(re_dir_open_read(dir, "cleanup-pre-rename-race.tmp", &pre_move_read),
        "open restored foreign source occupant");
  memset(race_buffer, 0, sizeof(race_buffer)); race_count = 0;
  check(re_file_read(pre_move_read, race_buffer, sizeof(race_buffer), &race_count),
        "read restored foreign source occupant");
  if (race_count != sizeof(pre_move_replacement) - 1 ||
      memcmp(race_buffer, pre_move_replacement, race_count) != 0) {
    fail("foreign source replacement must remain at its original basename", EIO);
  }
  check(re_file_close(pre_move_read), "close restored foreign source occupant");
  check(re_file_destroy(pre_move_read), "destroy restored foreign source occupant");
  re_file *pre_move_original_read = NULL;
  check(re_dir_open_read(dir, ".re-pinned-source-displaced", &pre_move_original_read),
        "open previously pinned inode preserved by race fixture");
  memset(race_buffer, 0, sizeof(race_buffer)); race_count = 0;
  check(re_file_read(pre_move_original_read, race_buffer, sizeof(race_buffer), &race_count),
        "read previously pinned inode preserved by race fixture");
  if (race_count != sizeof(pre_move_original) - 1 ||
      memcmp(race_buffer, pre_move_original, race_count) != 0) {
    fail("previously pinned inode must remain preserved after source substitution", EIO);
  }
  check(re_file_close(pre_move_original_read), "close preserved pre-rename original");
  check(re_file_destroy(pre_move_original_read), "destroy preserved pre-rename original");
  check(re_file_close(pre_move_identity), "close pre-rename pinned identity");
  check(re_file_destroy(pre_move_identity), "destroy pre-rename pinned identity");
  re_file *pre_move_tombstone = NULL;
  int pre_move_tombstone_rc = re_dir_open_read(dir, ".re-tombstone-pre-rename-race", &pre_move_tombstone);
  if (pre_move_tombstone_rc != ENOENT) fail("foreign source occupant must not remain displaced in tombstone", pre_move_tombstone_rc ? pre_move_tombstone_rc : EIO);
  check(re_dir_unlink(dir, "cleanup-pre-rename-race.tmp"), "remove restored pre-rename replacement fixture");
  check(re_dir_unlink(dir, ".re-pinned-source-displaced"), "remove preserved pre-rename original fixture");

  /* A substituted source name is rejected; neither the replacement nor the
     previously inspected inode is deleted by the quarantine attempt. */
  char substitute_saved[320];
  snprintf(identity_path, sizeof(identity_path), "%s/cleanup-substitute.tmp", archive);
  snprintf(substitute_saved, sizeof(substitute_saved), "%s/cleanup-substitute-original.saved", archive);
  check(re_dir_create_exclusive(dir, "cleanup-substitute.tmp", 0600, &file),
        "create cleanup substitution original");
  check(re_file_close(file), "close cleanup substitution original");
  check(re_file_destroy(file), "destroy cleanup substitution original");
  re_file *substitution_identity = NULL;
  check(re_dir_open_read(dir, "cleanup-substitute.tmp", &substitution_identity),
        "pin cleanup substitution original");
  if (rename(identity_path, substitute_saved) != 0) fail("move inspected cleanup candidate", errno);
  int substitute_fd = open(identity_path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (substitute_fd < 0) fail("create replacement cleanup occupant", errno);
  const char unexpected[] = "unexpected replacement";
  if (write(substitute_fd, unexpected, sizeof(unexpected) - 1) != (ssize_t)(sizeof(unexpected) - 1)) fail("write replacement cleanup occupant", errno ? errno : EIO);
  if (close(substitute_fd) != 0) fail("close replacement cleanup occupant", errno);
  int quarantine_rc = re_dir_publish_file_between(dir, "cleanup-substitute.tmp", substitution_identity,
                                                   quarantine_dir, "must-not-delete.quarantine", 1);
  if (quarantine_rc != ESTALE) fail("quarantine must reject replaced source identity", quarantine_rc ? quarantine_rc : EIO);
  struct stat replacement_stat;
  if (lstat(identity_path, &replacement_stat) != 0 || !S_ISREG(replacement_stat.st_mode)) {
    fail("unexpected replacement must remain at source name", errno ? errno : EIO);
  }
  snprintf(cleanup, sizeof(cleanup), "%s/must-not-delete.quarantine", archive);
  errno = 0;
  if (lstat(cleanup, &replacement_stat) == 0 || errno != ENOENT) {
    fail("mismatched source must not be published into quarantine", EIO);
  }
  check(re_dir_unlink(dir, "cleanup-substitute.tmp"), "remove test replacement under private test ownership");
  if (unlink(substitute_saved) != 0) fail("remove preserved original test inode", errno);
  check(re_file_close(substitution_identity), "close substitution identity");
  check(re_file_destroy(substitution_identity), "destroy substitution identity");

  snprintf(identity_path, sizeof(identity_path), "%s/cleanup-race.tmp", archive);
  snprintf(identity_saved, sizeof(identity_saved), "%s/cleanup-race-original.saved", archive);
  check(re_dir_create_exclusive(dir, "cleanup-race.tmp", 0600, &file), "create cleanup identity original");
  check(re_file_close(file), "close cleanup identity original");
  check(re_file_destroy(file), "destroy cleanup identity original");
  struct stat original_identity, saved_identity;
  if (stat(identity_path, &original_identity) != 0) fail("stat cleanup identity original", errno);
  if (rename(identity_path, identity_saved) != 0) fail("move inspected cleanup object", errno);
  int replacement_fd = open(identity_path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (replacement_fd < 0) fail("create substituted cleanup object", errno);
  const char substitute[] = "not-the-inspected-inode";
  if (write(replacement_fd, substitute, sizeof(substitute) - 1) != (ssize_t)(sizeof(substitute) - 1)) fail("write substituted cleanup object", errno ? errno : EIO);
  if (close(replacement_fd) != 0) fail("close substituted cleanup object", errno);
  check(re_dir_unlink(dir, "cleanup-race.tmp"), "basename unlink removes current name occupant");
  if (stat(identity_saved, &saved_identity) != 0 ||
      saved_identity.st_dev != original_identity.st_dev || saved_identity.st_ino != original_identity.st_ino) {
    fail("name substitution must not alter the previously inspected inode", EIO);
  }
  errno = 0;
  if (lstat(identity_path, &saved_identity) == 0 || errno != ENOENT) {
    fail("basename unlink removed the replacement at the name, proving it is not identity-bound", EIO);
  }

  if (rename(archive, displaced) || symlink(attacker, archive)) { perror("substitute parent"); return 1; }
  check(re_dir_create_exclusive(dir, "after-substitution.tmp", 0600, &file), "create via pinned directory after pathname substitution");
  check(re_file_close(file), "close after-substitution file");
  check(re_file_destroy(file), "destroy after-substitution file capability");
  check(re_dir_sync(dir), "directory fsync");

  /* Concurrent enumeration and descriptor-relative mutation on independent threads. */
  pthread_barrier_t race_barrier;
  int race_rc = pthread_barrier_init(&race_barrier, NULL, 5);
  if (race_rc) fail("initialize enumeration/mutation barrier", race_rc);
  pthread_t racers[4];
  race_args race_workers[4];
  for (int i = 0; i < 4; ++i) {
    race_workers[i] = (race_args){ .dir = dir, .barrier = &race_barrier, .worker_id = i, .result = 0 };
    race_rc = pthread_create(&racers[i], NULL, enumerate_and_mutate, &race_workers[i]);
    if (race_rc) fail("start enumeration/mutation worker", race_rc);
  }
  int race_wait = pthread_barrier_wait(&race_barrier);
  if (race_wait != 0 && race_wait != PTHREAD_BARRIER_SERIAL_THREAD) fail("release enumeration/mutation workers", race_wait);
  for (int i = 0; i < 4; ++i) {
    if (pthread_join(racers[i], NULL) != 0) fail("join enumeration/mutation worker", EIO);
    if (race_workers[i].result) fail("concurrent enumeration/mutation operation", race_workers[i].result);
  }
  pthread_barrier_destroy(&race_barrier);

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
  check(re_dir_close(quarantine_dir), "close quarantine directory");
  check(re_dir_destroy(quarantine_dir), "destroy quarantine directory capability");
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
  snprintf(cleanup, sizeof(cleanup), "%s/cleanup-race-original.saved", displaced); unlink(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/quarantine", displaced); rmdir(cleanup);
  snprintf(cleanup, sizeof(cleanup), "%s/sub", displaced); rmdir(cleanup);
  unlink(archive); /* remove the attacker-controlled symlink at the original pathname */
  if (rmdir(displaced) || rmdir(attacker) || rmdir(root)) { perror("cleanup test tree"); return 1; }
  printf("PASS: trusted component walk, descriptor-relative create/read/publish, no-replace and replace, symlink and parent-path substitution, demonstrated basename-unlink identity limitation, and close-vs-operation lifecycle (close waited %ld ms for the active operation)\n", elapsed_ms);
  return 0;
}
