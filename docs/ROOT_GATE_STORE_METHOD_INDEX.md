# RecursiveEarthStore public API index for root-gate migration

**Source:** server/store.ts at parent blob 916fbb48c1c2620d4683f6880b342c0a96873e5d (10,762 lines).  
**Purpose:** exhaustive symbol index of public methods found by scanning class declarations in this blob. This is an inventory aid, not a claim that every method is a filesystem reader/writer. Each symbol still requires a decision: root-gated persistent mutation, root-gated coherent disk read, strictly in-memory read/compute, lifecycle, or external operation outside the root gate.

## Lifecycle and persistence internals

| Line | Method | Required classification |
|---:|---|---|
| 1988 | constructor | Root-gated startup recovery and one coherent state selection |
| 2061 | close | Stop admission, drain transactions, sync and surface close/unlock errors |
| 2088 | isClosed | Lifecycle state read |
| 2092 | enforceAuditRetentionWithArchival | Store mutation + archive participant transaction |
| 2124 | restoreStateAfterFailedPersistence | In-memory rollback only; coordinate with persistence uncertainty |
| 2135 | pushAuditNoPersist | In-memory audit mutation; must not imply durable audit |
| 2152 | createPreOperationBackup | Backup + state root transaction or durable intent contract |
| 2200 | loadFromDisk | Root-gated coherent recovery/read |
| 2904 | readNativeStoreFile | Root transaction context required for coherent disk read |
| 2938 | publishNativeStoreFile | Root transaction context required |
| 2972 | removeNativeStoreFile | Root transaction context required |
| 2981 | restoreNativeStoreFile | Root transaction context required |
| 2986 | persistToDiskWithNative | Root transaction context required; currently single store-directory coordinator |
| 3028 | persistToDisk | Root transaction context required; contains path fallback |

## Public API symbol index

### Identity, owner and users

- 3144 isOwnerAuthConfigured
- 3160 claimOwnerPassword
- 3244 authenticateUser
- 3401 getUserById
- 3406 getUserByEmail
- 3412 getOwnerId
- 3416 isSessionRevoked
- 3420 revokeSession
- 3442 sanitizeUser
- 3447 listUsersForOwner
- 3451 createLoveUser
- 3532 updateUserGovernance

### Policies, sectors and descendants

- 3656 getPolicies
- 3660 updatePolicies
- 3703 listSectorsForUser
- 3718 createSector
- 3766 updateSector
- 3808 hasActiveIpException
- 3824 sanitizeDescendantForActor
- 3852 listDescendantsForUser
- 3877 getDescendantById
- 3881 createDescendant
- 4161 evolveDescendantVersion
- 4232 attemptDescendantExport
- 4413 launchDescendantContained
- 4557 updateDescendantPolicy
- 6019 verifyDescendantIntegrity
- 6037 getDescendantSeal
- 6041 executeInterDescendantBridgeCall
- 8642 getCurrentDescendantSyncRevision
- 8647 reconcileOfflineMutations

### Research, quantum and sessions

- 4356 listReverseEngineeringCases
- 4362 addReverseEngineeringCase
- 4373 listQuantumExperiments
- 4380 addQuantumExperiment
- 4391 getHardwareProfiles
- 4395 listAfekayeSessions
- 4399 addAfekayeSession

### Connections and desktop

- 4662 listConnectionChannelsForUser
- 4702 evaluateConnectionRequest
- 5001 getAvailableExternalConnectors
- 5081 registerConnectionChannel
- 5184 updateConnectionChannelStatus
- 5261 invokeGovernedChannelProbe
- 5575 getDesktopPreferences
- 5581 updateDesktopPreferences

### Audit, hydration, security and IP protection

- 5628 getSystemTelemetry
- 5654 listAuditLogs
- 5659 getAuditArchiveStatus
- 5669 listArchivedAuditLogs
- 5691 listHydrationConflicts
- 5696 resolveHydrationConflict
- 5768 recordAudit
- 5787 recordAuditDurably
- 5811 commitHydratedState
- 5838 getSupabaseStatus
- 5842 hydrateAndSyncSupabase
- 5949 getAntiRePolicy
- 5956 updateAntiRePolicy
- 6156 getActiveActorIsolation
- 6174 clearActorIsolation
- 6208 recordSecurityIncident
- 6302 grantIpException
- 6360 revokeIpException
- 6393 getIpProtectionSnapshot

### Ecosystem, balance and checkpoints

- 6414 getEcosystemConfigs
- 6421 getDualEcosystemSnapshot
- 6437 updateEcosystemConfig
- 6505 runNegativeSandboxSimulation
- 6646 createBalanceComparison
- 6778 createEcosystemCheckpoint
- 6836 restoreEcosystemCheckpoint

### RECOIN and wallets

- 7167 hasRecoinAccess
- 7173 getRecoinState
- 7222 updateRecoinPolicy
- 7326 ensureWallet
- 7370 awardVerifiedRecoin
- 7490 awardLoginCoin
- 9236 getEconomyOverview
- 9368 submitLoveContribution
- 9491 registerValueAsset
- 9539 transferRecoin

### Will, games, OS, social, sponsorship and creation registry

- 7601 hasWillAccess
- 7611 listWillSessions
- 7617 addWillSession
- 7632 hasGameAccess
- 7640 listGameModules
- 7656 listGameSessions
- 7662 createGameModule
- 7734 recordGamePlay
- 7808 updateGameModuleGovernance
- 7847 listOsProfiles
- 7854 hasOsIntelligenceAccess
- 7860 registerOsProfile
- 7917 updateOsProfileStatus
- 7954 listSocialCommunities
- 7966 listSocialMessages
- 7976 createSocialCommunity
- 8020 postSocialMessage
- 8070 moderateSocialMessage
- 8101 getSponsorshipSnapshot
- 8117 declareLaunchStatus
- 8180 createSponsorshipRequest
- 8253 updateSponsorshipStatus
- 8284 listCreationRegistry
- 8557 updateCreationLifecycle

### Atomic projects, reinvestment and Owner passkeys

- 9638 hasAtomicEarthAccess
- 9644 getAtomicEarthOverview
- 9678 createAtomicProject
- 9805 advanceAtomicLifecycle
- 9898 recordReinvestment
- 9962 listOwnerPasskeys
- 9966 registerOwnerPasskeyMeta
- 10006 removeOwnerPasskeyMeta

### Backup, import, export and restore

- 10043 getBackupStatusSnapshot
- 10073 createManualBackup
- 10118 verifyBackupById
- 10163 getNativeImportStagingDirectory
- 10181 removeStagedImportDirectory
- 10191 pruneExpiredStagedImports
- 10217 exportEncryptedBackup
- 10262 previewEncryptedBackupImport
- 10369 cancelStagedEncryptedImport
- 10383 confirmEncryptedBackupRestore

## Direct filesystem call sites in RecursiveEarthStore

The source scan found these direct path-based operations in server/store.ts. Each must be migrated to descriptor-relative, root-context-aware operations or explicitly justified as a non-governed temporary/test path:

| Line | Direct operation |
|---:|---|
| 2214 | fs.readFileSync(this.dataFile) in loadFromDisk fallback |
| 3049 | fs.lstatSync(filePath) |
| 3053 | fs.readFileSync(filePath) |
| 3065 | fs.unlinkSync(filePath) |
| 3066 | fs.openSync(parent directory) for directory fsync |
| 10049–10050 | fs.statSync on primary and last-good state for status |
| 10184 | fs.rmSync(stagedDir) |
| 10290 | fs.mkdirSync(import staging directory) |
| 10439, 10445 | read primary and last-good snapshots during restore |
| 10506 | read staged import bytes |
| 10562 | read prior primary state |
| 10698, 10711 | read restored primary/last-good state |
| 10701, 10714 | fs.rmSync primary/last-good files |

## Root-gate migration acceptance rules

1. Public state mutators must enter a root transaction before changing shared in-memory state and retain it through durable publication/receipt. Gating only persistToDisk is insufficient because two processes can race while mutating independent cached state snapshots.
2. In-memory readers that must represent one durable cross-participant generation need a consistent-read gate or an immutable generation snapshot.
3. Pure computations over immutable arguments can remain outside the gate.
4. Supabase/network work must never run while holding the root gate. Commit local intent/receipt first, perform remote work outside, then reacquire the root gate to commit acknowledgement.
5. Backup, audit, archive, Owner-proof, import/restore, displaced checkpoint and cleanup operations must declare all participants before acquiring locks.
6. Direct path-based storage operations remain blockers until migrated or proven to use a private temporary directory unrelated to protected state.
7. This index is tied to the exact source blob above. Any source change invalidates the line numbers and requires regeneration.
