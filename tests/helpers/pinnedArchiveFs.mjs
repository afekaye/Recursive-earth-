import { constants } from "node:fs";
import { lstat, open, mkdir, rename, unlink, readdir, link } from "node:fs/promises";

/**
 * Linux/procfs-only test adapter. It pins one already-open directory and
 * resolves all child operations through that descriptor. It is not imported
 * by application/production code and does not pin the directory's ancestors.
 */
const SAFE_CHILD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/;
const PINNED_DIRECTORY_STATES = new WeakMap();
function directoryState(value) {
  if (value === null || typeof value !== "object") return undefined;
  return PINNED_DIRECTORY_STATES.get(value);
}
function directoryPath(value) {
  const state = directoryState(value);
  if (!state || state.closed) throw new Error("pinned_fs_handle_closed");
  return `/proc/self/fd/${state.handle.fd}`;
}
export function isPinnedDirectoryCapability(value) {
  const state = directoryState(value);
  return Boolean(state && !state.closed);
}

function childName(name) {
  if (typeof name !== "string" || !SAFE_CHILD.test(name) || name === "." || name === "..") {
    throw new Error("pinned_fs_invalid_child_name");
  }
  return name;
}

export async function openPinnedDirectory(directoryPath) {
  if (process.platform !== "linux") {
    throw new Error("pinned_fs_unavailable_fail_closed");
  }
  const before = await lstat(directoryPath);
  if (before.isSymbolicLink() || !before.isDirectory()) {
    throw new Error("pinned_fs_not_directory");
  }
  const handle = await open(
    directoryPath,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0)
  );
  try {
    const after = await handle.stat();
    if (!after.isDirectory() || after.dev !== before.dev || after.ino !== before.ino) {
      throw new Error("pinned_fs_directory_changed_during_open");
    }
    const procPath = `/proc/self/fd/${handle.fd}`;
    const probe = await open(procPath, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
    await probe.close();
    return new PinnedDirectory(handle);
  } catch (error) {
    await handle.close();
    if (error?.code === "ENOENT" || error?.code === "EACCES") {
      throw new Error("pinned_fs_unavailable_fail_closed");
    }
    throw error;
  }
}

class PinnedDirectory {
  constructor(handle) {
    PINNED_DIRECTORY_STATES.set(this, { handle, closed: false });
    Object.defineProperty(this, "path", {
      enumerable: false,
      configurable: false,
      get() { return directoryPath(this); }
    });
    Object.freeze(this);
  }
  isOpen() { return isPinnedDirectoryCapability(this); }
  #child(name) {
    return `${directoryPath(this)}/${childName(name)}`;
  }
  async openRead(name) {
    const file = this.#child(name);
    const before = await lstat(file);
    if (before.isSymbolicLink() || !before.isFile()) throw new Error("pinned_fs_not_regular_file");
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const after = await handle.stat();
      if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) {
        throw new Error("pinned_fs_leaf_changed_during_open");
      }
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  async createExclusive(name, mode = 0o600) {
    return open(this.#child(name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode);
  }
  async mkdir(name, mode = 0o700) {
    return mkdir(this.#child(name), { mode });
  }
  async renameReplace(fromName, toName) {
    // Both names resolve beneath the same pinned directory. rename is atomic
    // on a single filesystem, but this API intentionally does not claim
    // no-replace semantics for the destination.
    return rename(this.#child(fromName), this.#child(toName));
  }
  async publishNoReplace(stagedName, destinationName) {
    // Atomic no-clobber publication for regular files on the same filesystem:
    // link() fails with EEXIST instead of replacing an existing destination.
    // The staged file must be closed, immutable and fully synced by its caller.
    const stagedPath = this.#child(stagedName);
    const destinationPath = this.#child(destinationName);
    const stagedStat = await lstat(stagedPath);
    if (stagedStat.isSymbolicLink() || !stagedStat.isFile()) {
      throw new Error("pinned_fs_publish_source_not_regular_file");
    }
    await link(stagedPath, destinationPath);
    const publishedStat = await lstat(destinationPath);
    if (!publishedStat.isFile() || publishedStat.dev !== stagedStat.dev ||
        publishedStat.ino !== stagedStat.ino) {
      throw new Error("pinned_fs_publish_identity_mismatch");
    }
    // If this unlink fails, the destination is already published. The caller
    // must treat the acknowledgement as uncertain and reconcile by reading it.
    await unlink(stagedPath);
  }
  async unlink(name) {
    return unlink(this.#child(name));
  }
  async list() {
    return readdir(directoryPath(this));
  }
  async sync() {
    const state = directoryState(this);
    if (!state || state.closed) throw new Error("pinned_fs_handle_closed");
    await state.handle.sync();
  }
  async close() {
    const state = directoryState(this);
    if (!state || state.closed) return;
    state.closed = true;
    await state.handle.close();
  }
}


/**
 * Opens an absolute directory path by traversing every component from the
 * filesystem root through already-open directory descriptors. No component
 * is followed if it is a symlink. Parent directories must not be group/world
 * writable, except a root-owned sticky directory such as /tmp; each opened
 * component must be root-owned or owned by the current service UID and must
 * not be group/world writable.
 *
 * This remains a Linux /proc/self/fd prototype. It does not inspect extended
 * ACLs or mount-namespace attacks; production should prefer openat2 with
 * RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS and an
 * independently established trusted root descriptor.
 */
export async function openTrustedDirectoryChain(absolutePath, options = {}) {
  if (process.platform !== "linux" || typeof process.getuid !== "function") {
    throw new Error("pinned_fs_unavailable_fail_closed");
  }
  if (typeof absolutePath !== "string" || !absolutePath.startsWith("/") ||
      absolutePath.includes("\0")) {
    throw new Error("pinned_fs_invalid_absolute_path");
  }
  const components = absolutePath.split("/").slice(1);
  if (components.length === 0 || components.some(name => !name || name === "." || name === ".." || !SAFE_CHILD.test(name))) {
    throw new Error("pinned_fs_invalid_path_component");
  }

  const flags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
  let handle = await open("/", flags);
  let current = new PinnedDirectory(handle);
  const uid = process.getuid();

  try {
    for (let index = 0; index < components.length; index++) {
      const component = components[index];
      const parentStat = await handle.stat();
      const parentMode = parentStat.mode & 0o7777;
      const parentWritable = (parentMode & 0o022) !== 0;
      const rootStickyParent = (parentMode & 0o1000) !== 0 && parentStat.uid === 0;
      if (parentStat.uid !== 0 && parentStat.uid !== uid) {
        throw new Error("pinned_fs_untrusted_parent_owner");
      }
      if (parentWritable && !rootStickyParent) {
        throw new Error("pinned_fs_untrusted_parent_permissions");
      }

      let nextHandle;
      try {
        // Deterministic race hook: parent is pinned, but child is not yet opened.
        await options.beforeComponentOpen?.({ component, index, parentDev: parentStat.dev, parentIno: parentStat.ino });
        nextHandle = await open(`${directoryPath(current)}/${component}`, flags);
        const childStat = await nextHandle.stat();
        if (!childStat.isDirectory()) throw new Error("pinned_fs_component_not_directory");
        if (childStat.uid !== 0 && childStat.uid !== uid) {
          throw new Error("pinned_fs_untrusted_component_owner");
        }
        const childMode = childStat.mode & 0o7777;
        const childWritable = (childMode & 0o0022) !== 0;
        const rootStickyChild = (childMode & 0o1000) !== 0 && childStat.uid === 0;
        if (childWritable && !rootStickyChild) {
          throw new Error("pinned_fs_untrusted_component_permissions");
        }
        await options.afterComponentOpen?.({
          component,
          index,
          uid: childStat.uid,
          mode: childStat.mode & 0o7777,
          dev: childStat.dev,
          ino: childStat.ino,
        });
      } catch (error) {
        if (nextHandle) await nextHandle.close();
        if (error?.code === "ELOOP" || error?.code === "ENOTDIR") {
          throw new Error("pinned_fs_symlink_or_non_directory_component");
        }
        throw error;
      }

      await current.close();
      handle = nextHandle;
      current = new PinnedDirectory(handle);
    }
    return current;
  } catch (error) {
    await current.close();
    throw error;
  }
}
