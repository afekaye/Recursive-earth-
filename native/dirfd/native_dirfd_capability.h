#ifndef RE_NATIVE_DIRFD_CAPABILITY_H
#define RE_NATIVE_DIRFD_CAPABILITY_H

#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>
#include <sys/stat.h>
#ifdef RE_TESTING
#include <pthread.h>
#endif

typedef struct re_dir re_dir;
typedef struct re_file re_file;
typedef struct { uint32_t identity_abi_version; uint32_t flags; uint64_t mnt_id_unique; } re_mount_identity_v4;
#define RE_MOUNT_IDENTITY_ABI_V4 4U
#define RE_MOUNT_ID_UNIQUE_VALID 1U
typedef struct { uint32_t identity_abi_version; uint32_t flags; uint64_t dev; uint64_t ino; uint32_t mode; uint32_t uid; uint32_t gid; } re_directory_identity_v5;
#define RE_DIRECTORY_IDENTITY_ABI_V5 5U
#define RE_DIRECTORY_IDENTITY_VALID 1U
typedef struct { uint64_t dev, ino; int64_t size; uint32_t mode; int64_t mtime_sec, ctime_sec; uint32_t mtime_nsec, ctime_nsec; } re_entry_identity;
typedef struct { uint64_t dev, ino; int64_t size; uint32_t mode; int64_t mtime_sec, ctime_sec; uint32_t mtime_nsec, ctime_nsec; } re_archive_entry_identity;
typedef struct { char *name; struct stat metadata; } re_dir_entry;

/* Returns 0 or an errno value. All descriptors remain private to this API. */
int re_dir_open_trusted(const char *absolute_path, re_dir **out);
/* Returns the unique mount ID for this already-open participant directory descriptor; unsupported kernels fail closed. */
int re_dir_get_mount_identity_v4(re_dir *dir, re_mount_identity_v4 *out);
/* Returns durable descriptor-bound device/inode and ownership metadata for this open directory. */
int re_dir_get_directory_identity_v5(re_dir *dir, re_directory_identity_v5 *out);
int re_dir_open_child(re_dir *parent, const char *name, re_dir **out);
/* Archive-only component APIs: validate strict UTF-8 and atomically verify the expected entry identity. */
int re_dir_open_child_archive(re_dir *parent, const char *name, const re_archive_entry_identity *expected, re_dir **out);
int re_dir_open_read_archive(re_dir *parent, const char *name, const re_archive_entry_identity *expected, re_file **out);
int re_dir_list_entries(re_dir *dir, re_dir_entry **entries, size_t *count);
void re_dir_entries_free(re_dir_entry *entries, size_t count);
int re_dir_assert_identity(re_dir *dir, const re_entry_identity *expected);
int re_dir_assert_child_identity(re_dir *parent, const char *name, re_dir *pinned_child);
int re_dir_assert_child_archive_identity(re_dir *parent, const char *name, re_dir *pinned_child);
int re_dir_assert_archive_file_identity(re_dir *dir, const char *name, re_file *identity_file);
int re_file_assert_identity(re_file *file, const re_entry_identity *expected);
/* Require a service-private directory owned by the effective UID with no group/other access. */
int re_dir_assert_private(re_dir *dir);
int re_dir_lock_exclusive(re_dir *dir);
int re_dir_unlock(re_dir *dir);
int re_dir_assert_locked(re_dir *dir);
int re_dir_mkdir(re_dir *parent, const char *name, mode_t mode);
int re_dir_open_read(re_dir *parent, const char *name, re_file **out);
/* Open a persistent lock inode relative to the retained directory and acquire nonblocking exclusive flock. */
int re_dir_open_lock(re_dir *parent, const char *name, re_file **out);
int re_dir_create_exclusive(re_dir *parent, const char *name, mode_t mode, re_file **out);
int re_file_read(re_file *file, void *buffer, size_t capacity, size_t *bytes_read);
int re_file_read_at(re_file *file, off_t offset, void *buffer, size_t capacity, size_t *bytes_read);
int re_file_assert_unchanged(re_file *file);
int re_dir_assert_file_identity(re_dir *dir, const char *name, re_file *identity_file);
int re_file_write(re_file *file, const void *buffer, size_t length, size_t *bytes_written);
int re_file_sync(re_file *file);
int re_file_close(re_file *file);
int re_dir_publish(re_dir *dir, const char *staged, const char *target, int no_replace);
/* Atomic cross-directory rename; both pinned directories must be private to euid. */
int re_dir_publish_between(re_dir *source, const char *staged, re_dir *target_dir, const char *target, int no_replace);
/* Rename only when source name still resolves to the inode pinned by identity_file. */
int re_dir_publish_file_between(re_dir *source, const char *source_name, re_file *identity_file, re_dir *target_dir, const char *target_name, int no_replace);
int re_dir_unlink(re_dir *dir, const char *name);
int re_dir_rmdir(re_dir *dir, const char *name);
typedef enum { RE_PINNED_REMOVED = 0, RE_PINNED_STALE = 1, RE_PINNED_ABSENT = 2, RE_PINNED_UNCERTAIN = 3 } re_pinned_remove_outcome;
typedef enum { RE_PINNED_MOVE_MOVED = 0, RE_PINNED_MOVE_STALE = 1, RE_PINNED_MOVE_ABSENT = 2, RE_PINNED_MOVE_UNCERTAIN = 3 } re_pinned_move_outcome;

/* Requires a private, exclusively locked parent. The exact opened inode is moved to a random tombstone, verified, then removed. */
int re_dir_unlink_pinned(re_dir *dir, const char *name, re_file *identity_file, re_pinned_remove_outcome *outcome);
int re_dir_rmdir_pinned(re_dir *dir, const char *name, re_dir *identity_directory, re_pinned_remove_outcome *outcome);
/* Durable two-step deletion: move the pinned entry to a caller-named tombstone,
 * fsync and verify it; later unlink only that tombstone while still pinned. */
int re_dir_move_pinned_to_tombstone(re_dir *dir, const char *name, const char *tombstone_name, re_file *identity_file, re_pinned_move_outcome *outcome);
int re_dir_move_directory_to_tombstone(re_dir *dir, const char *name, const char *tombstone_name, re_dir *identity_directory, re_pinned_move_outcome *outcome);
int re_dir_unlink_pinned_tombstone(re_dir *dir, const char *tombstone_name, re_file *identity_file, re_pinned_remove_outcome *outcome);
int re_dir_rmdir_pinned_tombstone(re_dir *dir, const char *tombstone_name, re_dir *identity_directory, re_pinned_remove_outcome *outcome);
int re_dir_list(re_dir *dir, char ***names, size_t *count);
void re_dir_list_free(char **names, size_t count);
int re_dir_sync(re_dir *dir);
int re_dir_close(re_dir *dir);
/* Destroy only after close and after all callers have stopped using the object. */
int re_dir_destroy(re_dir *dir);
int re_file_destroy(re_file *file);
#ifdef RE_TESTING
int re_dir_test_hold(re_dir *dir, pthread_barrier_t *barrier);
int re_dir_test_swap_pinned_tombstone_after_rename(re_dir *dir);
int re_dir_test_fail_next_unlock(re_dir *dir, int error_code);
#endif

#endif
