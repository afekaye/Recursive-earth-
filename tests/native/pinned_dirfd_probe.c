#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef SYS_openat2
#error "SYS_openat2 is required; refusing to build a path-based fallback"
#endif
#ifndef SYS_renameat2
#error "SYS_renameat2 is required; refusing to build a path-based fallback"
#endif

static int fail(const char *what) {
  fprintf(stderr, "FAIL: %s: %s\n", what, strerror(errno));
  return 1;
}

static int open_child(int dirfd, const char *name, int flags, mode_t mode) {
  struct open_how how = {
    .flags = (unsigned long long)flags,
    .mode = (unsigned long long)mode,
    .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS
  };
  return (int)syscall(SYS_openat2, dirfd, name, &how, sizeof(how));
}

static int rename_noreplace(int dirfd, const char *from, const char *to) {
  return (int)syscall(SYS_renameat2, dirfd, from, dirfd, to, RENAME_NOREPLACE);
}

int main(void) {
  char root[] = "/tmp/re-dirfd-probe-XXXXXX";
  char archive[256], displaced[256], attacker[256];
  int rootfd = -1, dirfd = -1, filefd = -1, rc = 1;
  struct stat st;
  char marker[32] = {0};

  if (!mkdtemp(root)) return fail("mkdtemp");
  snprintf(archive, sizeof(archive), "%s/archive", root);
  snprintf(displaced, sizeof(displaced), "%s/archive-displaced", root);
  snprintf(attacker, sizeof(attacker), "%s/attacker", root);
  if (mkdir(archive, 0700) || mkdir(attacker, 0700)) return fail("mkdir test directories");

  rootfd = open(root, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (rootfd < 0) return fail("open root");
  dirfd = open_child(rootfd, "archive", O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0);
  if (dirfd < 0) {
    if (errno == ENOSYS || errno == EINVAL || errno == EPERM) {
      fprintf(stderr, "UNSUPPORTED: openat2 unavailable or blocked; no fallback attempted\n");
      goto cleanup;
    }
    fail("openat2 archive");
    goto cleanup;
  }

  filefd = open_child(dirfd, "staged.tmp", O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (filefd < 0) { fail("openat2 exclusive create"); goto cleanup; }
  if (write(filefd, "pinned", 6) != 6 || fsync(filefd)) { fail("write/fsync staged file"); goto cleanup; }
  if (close(filefd)) { filefd = -1; fail("close staged file"); goto cleanup; }
  filefd = -1;

  if (rename_noreplace(dirfd, "staged.tmp", "published.dat")) {
    if (errno == ENOSYS || errno == EINVAL || errno == EPERM) {
      fprintf(stderr, "UNSUPPORTED: renameat2 no-replace unavailable; no fallback attempted\n");
      goto cleanup;
    }
    fail("renameat2 RENAME_NOREPLACE");
    goto cleanup;
  }
  errno = 0;
  if (rename_noreplace(dirfd, "published.dat", "published.dat") != -1 || errno != EEXIST) {
    fprintf(stderr, "FAIL: no-replace rename did not reject existing destination\n");
    goto cleanup;
  }

  if (symlinkat("/etc/passwd", dirfd, "link-leaf")) { fail("symlinkat"); goto cleanup; }
  errno = 0;
  if (open_child(dirfd, "link-leaf", O_RDONLY | O_CLOEXEC, 0) != -1 ||
      (errno != ELOOP && errno != EXDEV)) {
    fprintf(stderr, "FAIL: openat2 accepted symlink leaf or returned unexpected error\n");
    goto cleanup;
  }
  errno = 0;
  if (open_child(dirfd, "../attacker/escape", O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600) != -1 ||
      (errno != EXDEV && errno != EINVAL && errno != ENOENT)) {
    fprintf(stderr, "FAIL: openat2 accepted traversal or returned unexpected error\n");
    goto cleanup;
  }

  if (rename(archive, displaced) || symlink(attacker, archive)) { fail("substitute original parent pathname"); goto cleanup; }
  filefd = open_child(dirfd, "after-substitution.dat", O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (filefd < 0) { fail("create through pinned dirfd after pathname substitution"); goto cleanup; }
  if (write(filefd, "still-pinned", 12) != 12 || fsync(filefd)) { fail("write after substitution"); goto cleanup; }
  if (close(filefd)) { filefd = -1; fail("close post-substitution file"); goto cleanup; }
  filefd = -1;
  if (fstatat(dirfd, "after-substitution.dat", &st, AT_SYMLINK_NOFOLLOW) ||
      !S_ISREG(st.st_mode)) { fail("verify pinned directory object"); goto cleanup; }
  if (fsync(dirfd)) { fail("fsync pinned directory"); goto cleanup; }

  filefd = open_child(dirfd, "after-substitution.dat", O_RDONLY | O_CLOEXEC, 0);
  if (filefd < 0 || read(filefd, marker, sizeof(marker)) != 12 ||
      memcmp(marker, "still-pinned", 12) != 0) { fail("read through pinned descriptor"); goto cleanup; }

  printf("PASS: openat2 constrained child resolution, traversal/symlink rejection, "
         "renameat2 no-replace, directory-fd anchoring after parent substitution, fsync\n");
  rc = 0;

cleanup:
  if (filefd >= 0) close(filefd);
  if (dirfd >= 0) {
    unlinkat(dirfd, "published.dat", 0);
    unlinkat(dirfd, "link-leaf", 0);
    unlinkat(dirfd, "after-substitution.dat", 0);
    close(dirfd);
  }
  if (rootfd >= 0) close(rootfd);
  unlink(displaced[0] ? displaced : "/nonexistent");
  unlink(archive);
  rmdir(displaced);
  rmdir(archive);
  rmdir(attacker);
  rmdir(root);
  return rc;
}
