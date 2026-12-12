import { constants } from "node:fs";
import { lstat, open, mkdir, rename, unlink, readdir } from "node:fs/promises";

/**
 * Linux/procfs-only test adapter. It pins one already-open directory and
 * resolves all child operations through that descriptor. It is not imported
 * by application/production code and does not pin the directory's ancestors.
 */
const SAFE_CHILD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/;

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
  #handle;
  #closed = false;
  constructor(handle) {
    this.#handle = handle;
    this.path = `/proc/self/fd/${handle.fd}`;
  }
  #child(name) {
    if (this.#closed) throw new Error("pinned_fs_handle_closed");
    return `${this.path}/${childName(name)}`;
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
  async unlink(name) {
    return unlink(this.#child(name));
  }
  async list() {
    if (this.#closed) throw new Error("pinned_fs_handle_closed");
    return readdir(this.path);
  }
  async sync() {
    if (this.#closed) throw new Error("pinned_fs_handle_closed");
    await this.#handle.sync();
  }
  async close() {
    if (this.#closed) return;
    this.#closed = true;
    await this.#handle.close();
  }
}
