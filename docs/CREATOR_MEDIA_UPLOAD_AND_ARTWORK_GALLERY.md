# Creator Media Upload, Moderation & Currency Artwork Gallery

**Status:** Architecture and acceptance contract only. Binary uploads and gallery replacement are not enabled.
**Branch:** `feat/competition-recoin-governance`
**Safety:** Existing bundled artwork and application assets remain unchanged. No database migration, cloud-storage mutation, deployment, or public media publication is authorized by this document.

## Repository reality verified

The current feature branch contains three bundled image assets under `src/assets/images`:
- `afekaye_monolith_emblem_1795870515323.jpg`
- `quantum_cryostat_lattice_1795870514322.jpg`
- `recursive_earth_core_1795870514535.jpg`

The overview component references the Recursive Earth core image. The inspected sector catalogue and desktop application components do not contain a ten-image gallery or ten existing currency-image slots. The ten sequential artwork competitions are competition programmes, not proof that a ten-image gallery already exists.

## Required lifecycle

1. **Upload staging:** Authenticated participant uploads a file to private quarantine. The server derives the media type from file signatures, not the browser-supplied MIME type; enforces per-type size and dimension/duration limits; generates a random storage key; computes SHA-256; and rejects path traversal, active content, malformed files and duplicate hashes.
2. **Rights and consent:** Capture creator/rights-holder identity, permission or license evidence, permitted display/use scope, attribution preference, territory, expiry, sponsorship disclosure and consent for public display. Consent to competition entry must not imply consent to public promotion or commercial reuse.
3. **Moderation:** Pending media is private. Automated checks may flag risks but cannot approve consequential publication. Owner or explicitly authorized moderator records the decision, reason and timestamp. Rejected content remains private and is subject to the documented retention/appeal policy.
4. **Competition entry:** Store a media ID/reference and provenance metadata in the competition entry. Do not embed large binary blobs in the JSON state or RECOIN ledger.
5. **Artwork slot publishing:** Each of the ten sequential artwork editions has a stable slot ID and immutable version history. An approved media version is staged for a slot; Owner explicitly publishes it. Publishing creates a new current version and preserves the previous version for rollback. It never changes currency denomination, RECOIN unit identity, balances or transaction history.
6. **Public delivery:** Only approved, published media receives a public delivery URL. Private originals, quarantine files and moderation evidence are never served through the public static directory.
7. **Deletion and retention:** Use tombstones and retention rules; do not silently erase evidence needed for disputes, audit or restoration. Provide a reversible Owner withdrawal and restore path.

## Storage prerequisite

Before binary uploads are enabled, choose and verify a durable storage backend compatible with the deployment environment. It must support private objects, server-side authorization, bounded uploads, safe download delivery, object versioning or immutable keys, lifecycle/retention, and complete backup/restore integration. The current application JSON backup does not prove that arbitrary media files would be backed up or restored. Do not assume an ephemeral application filesystem is durable. Do not enable Supabase Storage or alter Supabase configuration/schema without separate Owner approval.

## API contract (not yet implemented)

- `POST /api/media/stage` — authenticated upload to private quarantine; returns media ID and checksum.
- `GET /api/media/mine` — participant's own media and moderation state.
- `GET /api/owner/media` — Owner moderation queue.
- `PATCH /api/owner/media/:id/moderation` — Owner/authorized moderator decision with reason.
- `POST /api/owner/artwork-slots/:slotId/versions` — stage an approved artwork version.
- `POST /api/owner/artwork-slots/:slotId/publish` — explicit Owner publication.
- `POST /api/owner/artwork-slots/:slotId/rollback` — restore a previous published version.

All write routes must enforce server-side permissions, audit events, idempotency, bounded request sizes, durable persistence and rollback on failure. Public media delivery must resolve only published media IDs, never user-supplied filesystem paths.

## Acceptance tests

- Reject spoofed MIME types, invalid signatures, oversized files, traversal names, malformed images/videos and unsupported formats.
- Verify ownership isolation, Owner-only moderation/publication, optional public-promotion consent and rights-expiry handling.
- Verify duplicate checksum handling, idempotent retries, audit completeness and private quarantine.
- Verify the ten stable artwork slots can be versioned, published and rolled back without altering currency or RECOIN financial records.
- Verify backups include media metadata and binary objects, restore checksums, and restore both current and previous slot versions.
- Verify failed uploads/publications leave no partial public object or inconsistent competition entry.
- Verify existing bundled images remain byte-identical until an Owner-approved replacement is published.

## Release gate

No media upload or public gallery replacement should be enabled until the storage backend, backup/restore lifecycle, moderation authorization, rights model and tests above are implemented and verified. The annual competition calendar currently creates draft programmes only; it does not publish artwork or accept binary uploads.
