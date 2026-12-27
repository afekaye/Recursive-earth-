# Production native descriptor boundary

The production Node-API descriptor addon is built from this directory. C implementation,
public C header, and Node-API binding live under `native/dirfd/`; they are not owned
by the test tree.

`tests/native/native_dirfd_capability.c`, `native_dirfd_capability.h`, and
`native_dirfd_capability_napi.c` remain compatibility include shims for the
existing native lifecycle and fault-injection harnesses. They include the canonical
production sources from this directory so tests and the production addon cannot
silently compile divergent implementations.

The addon remains Linux-only and requires Node-API headers. The build script produces
`build/native/native_dirfd_capability.node` and a separate test-only failpoint addon.
The test-only artifact must never be loaded by the production service.

This directory move does not wire the innovation-engine journal, lease history,
emergency-stop outbox, peer transport, or Owner-proof lifecycle into the application.
Those require separately implemented and tested production adapters.
