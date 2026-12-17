#ifndef RE_NATIVE_STATE_COMMIT_LOCK_H
#define RE_NATIVE_STATE_COMMIT_LOCK_H
#include <stdint.h>
typedef struct re_state_lock re_state_lock;
int re_state_lock_acquire(int trusted_dirfd, unsigned wait_ms, re_state_lock **out);
int re_state_lock_validate(re_state_lock *lock, uint64_t *generation);
int re_state_lock_release(re_state_lock *lock);
#endif
