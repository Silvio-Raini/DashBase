import type { Env } from "./env.js";
import type { Mailer } from "./mail.js";
import type { Store } from "./store/types.js";
import type { ObjectStorage } from "./storage/s3.js";
import type { StoragePathConfig } from "./storage-path.js";

export interface Deps {
    env: Env;
    store: Store;
    storage: ObjectStorage;
    storagePath: StoragePathConfig;
    mailer: Mailer;
    now: () => Date;
}
