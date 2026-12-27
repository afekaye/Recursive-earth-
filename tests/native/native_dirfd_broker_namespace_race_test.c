#define _GNU_SOURCE
#include "native_dirfd_capability.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static void fail(const char *what, int error) {
  fprintf(stderr, "FAIL: %s: %s (%d)\n", what, strerror(error), error);
  exit(1);
}
static void require(int error, const char *what) { if (error) fail(what, error); }

static void close_file(re_file *file) {
  if (!file) return;
  require(re_file_close(file), "close file capability");
  require(re_file_destroy(file), "destroy file capability");
}
static void close_dir(re_dir *dir) {
  if (!dir) return;
  require(re_dir_close(dir), "close directory capability");
  require(re_dir_destroy(dir), "destroy directory capability");
}
static void write_exact(int fd, const char *value) {
  size_t length = strlen(value), offset = 0;
  while (offset < length) {
    ssize_t n = write(fd, value + offset, length - offset);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) fail("write synchronization token", n < 0 ? errno : EIO);
    offset += (size_t)n;
  }
}
static void read_exact(int fd, char *buffer, size_t capacity) {
  size_t offset = 0;
  while (offset + 1 < capacity) {
    ssize_t n = read(fd, buffer + offset, 1);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) fail("read synchronization token", n < 0 ? errno : EPIPE);
    offset += (size_t)n;
    if (buffer[offset - 1] == '\n') { buffer[offset] = '\0'; return; }
  }
  fail("synchronization token too long", EOVERFLOW);
}
static void seed(re_dir *dir) {
  re_file *file = NULL;
  require(re_dir_create_exclusive(dir, "candidate.dat", 0600, &file), "create candidate");
  const char original[] = "broker-owned-original-inode";
  size_t written = 0;
  require(re_file_write(file, original, sizeof(original) - 1, &written), "write candidate");
  if (written != sizeof(original) - 1) fail("short candidate write", EIO);
  require(re_file_sync(file), "sync candidate");
  close_file(file);
  require(re_dir_sync(dir), "sync seeded participant directory");
}
static void race(re_dir *dir, const char *ready_path, const char *release_path) {
  require(re_dir_lock_exclusive(dir), "acquire broker participant lock");
  require(re_dir_assert_locked(dir), "assert broker participant lock");
  re_file *pinned = NULL;
  require(re_dir_open_read(dir, "candidate.dat", &pinned), "pin expected predecessor");
  require(re_dir_assert_file_identity(dir, "candidate.dat", pinned), "validate expected predecessor before race barrier");

  int ready = open(ready_path, O_WRONLY | O_CLOEXEC);
  if (ready < 0) fail("open ready FIFO", errno);
  write_exact(ready, "checked\n");
  if (close(ready) != 0) fail("close ready FIFO", errno);

  int release = open(release_path, O_RDONLY | O_CLOEXEC);
  if (release < 0) fail("open release FIFO", errno);
  char token[32] = {0};
  read_exact(release, token, sizeof(token));
  if (close(release) != 0) fail("close release FIFO", errno);
  if (strcmp(token, "release\n") != 0) fail("invalid release token", EPROTO);

  /* The second OS process has now attempted a same-name replacement while
     this service process held the root/participant transaction boundary.
     Success is possible only if the namespace boundary was broken. */
  re_pinned_move_outcome outcome = RE_PINNED_MOVE_UNCERTAIN;
  require(re_dir_move_pinned_to_tombstone(dir, "candidate.dat", ".re-tombstone-broker-race", pinned, &outcome),
          "move the exact pinned predecessor to retained tombstone");
  if (outcome != RE_PINNED_MOVE_MOVED) fail("expected predecessor move did not complete", ESTALE);
  require(re_dir_sync(dir), "sync participant after tombstone move");

  re_file *tombstone = NULL;
  require(re_dir_open_read(dir, ".re-tombstone-broker-race", &tombstone), "open retained tombstone");
  char bytes[128] = {0}; size_t count = 0;
  require(re_file_read(tombstone, bytes, sizeof(bytes), &count), "read retained tombstone");
  const char expected[] = "broker-owned-original-inode";
  if (count != sizeof(expected) - 1 || memcmp(bytes, expected, count) != 0)
    fail("retained tombstone is not the pinned predecessor", EIO);
  close_file(tombstone);
  close_file(pinned);

  re_dir_entry *entries = NULL; size_t entry_count = 0;
  require(re_dir_list_entries(dir, &entries, &entry_count), "enumerate participant after race");
  int target_present = 0, tombstone_present = 0;
  for (size_t i = 0; i < entry_count; ++i) {
    if (strcmp(entries[i].name, "candidate.dat") == 0) target_present = 1;
    if (strcmp(entries[i].name, ".re-tombstone-broker-race") == 0) tombstone_present = 1;
  }
  re_dir_entries_free(entries, entry_count);
  if (target_present || !tombstone_present) fail("unexpected target/tombstone inventory after broker move", EIO);

  require(re_dir_unlock(dir), "release broker participant lock");
  puts("PASS: distinct-UID writer was excluded at the deterministic pre-rename barrier; pinned predecessor retained.");
}

int main(int argc, char **argv) {
  if (argc != 3 && argc != 5) {
    fprintf(stderr, "usage: %s TRUSTED_DIR seed | %s TRUSTED_DIR race READY_FIFO RELEASE_FIFO\n", argv[0], argv[0]);
    return 2;
  }
  re_dir *dir = NULL;
  require(re_dir_open_trusted(argv[1], &dir), "open broker-owned participant");
  require(re_dir_assert_private(dir), "assert service-private participant");
  if (strcmp(argv[2], "seed") == 0 && argc == 3) seed(dir);
  else if (strcmp(argv[2], "race") == 0 && argc == 5) race(dir, argv[3], argv[4]);
  else fail("invalid mode/arguments", EINVAL);
  close_dir(dir);
  return 0;
}
