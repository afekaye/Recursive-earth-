/**
 * Compatibility entrypoint for the historical root-level projectArchive module.
 * Keep every caller on the descriptor-pinned implementation so a legacy import
 * cannot silently reintroduce pathname-based collection and readFileSync races.
 */
export * from './server/projectArchive.ts';
