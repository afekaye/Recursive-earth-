export function initializeExternalAnchor(trustDir: string, key: Buffer, genesisDigest: string): Promise<{generation:number;manifestDigest:string}>;
export function sealNextManifest(payload: {generation:number;[key:string]:unknown}, trustDir: string): Promise<{payload:unknown;integrity:{generation:number;manifestDigest:string;previousDigest:string;mac:string}}>;
export function verifyAndAdvanceAnchor(envelope: unknown, trustDir: string): Promise<{status:"already_anchored"|"anchor_advanced";generation:number}>;
