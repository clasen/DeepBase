import { DeepBase, DeepBaseDriver, DeepBaseDriverOptions, DeepBaseOptions } from 'deepbase';

export interface BloodBusyRetryOptions {
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
}

/**
 * - `fast`: never waits for the disk. A power cut can damage the file.
 * - `balanced`: a power cut can lose the latest commits, never damage the file.
 * - `safe`: every commit reaches the disk before it resolves.
 */
export type BloodDurability = 'fast' | 'balanced' | 'safe';

export interface BloodDriverOptions extends DeepBaseDriverOptions {
    /** File name without extension. Defaults to `default`. */
    name?: string;
    /** Required absolute storage directory. */
    path: string;
    /** Defaults to `balanced`. */
    durability?: BloodDurability;
    busyTimeoutMs?: number;
    busyRetry?: BloodBusyRetryOptions;
    /**
     * Builds an index for a field once queries have scanned a collection for it
     * often enough. Defaults to `true`. With `false`, `vacuum()` removes the
     * indexes the file has.
     */
    autoIndex?: boolean;
}

export class BloodDriver extends DeepBaseDriver {
    constructor(options: BloodDriverOptions);

    name: string;
    path: string;
    fileName: string;
    durability: BloodDurability;
    busyTimeoutMs: number;
    busyRetry: Required<BloodBusyRetryOptions>;
    autoIndex: boolean;

    /** Synchronous `get()`. Connects on first use. */
    getSync(...path: Array<string | number>): any;

    /** Verifies every checksum of the database file. Resolves with `ok` or a description. */
    checkIntegrity(): Promise<string>;

    /**
     * Copies the database to `destination` while it stays in use, then verifies
     * the copy. Rejects with code `DEEPBLOOD_BACKUP_CORRUPT` when it does not verify.
     */
    backup(destination: string): Promise<string>;

    /** Packs every row again and gives the free space back to the system. */
    vacuum(): Promise<void>;

    /** Folds the log into the database file. */
    checkpoint(): Promise<void>;
}

/** A DeepBase that stores its data in one deepblood file. */
export class DeepBlood extends DeepBase {
    constructor(storage: BloodDriverOptions, options?: DeepBaseOptions);

    getDriver(index?: 0): BloodDriver;
}

export default DeepBlood;
