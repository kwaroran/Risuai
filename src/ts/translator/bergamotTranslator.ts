import { LatencyOptimisedTranslator, TranslatorBacking } from "@browsermt/bergamot-translator";

// Cache Translations Models
class CacheDB {
    private readonly dbName: string;
    private readonly storeName: string = "cache";

    constructor(dbName: string = "cache") {
        this.dbName = dbName;
    }

    private async getDB(): Promise<IDBDatabase> {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, 1);

            request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
                const db = (event.target as IDBOpenDBRequest).result;
                if (!db.objectStoreNames.contains(this.storeName)) {
                    db.createObjectStore(this.storeName, { keyPath: "url" });
                }
            };

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async load(url: string, checksum: string): Promise<ArrayBuffer | null> {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(this.storeName, "readonly");
            const store = transaction.objectStore(this.storeName);
            const request = store.get(url);

            request.onsuccess = () => {
                const result = request.result;
                if (result && result.checksum === checksum) {
                    resolve(result.buffer);
                } else {
                    resolve(null);
                }
            };

            request.onerror = () => reject(request.error);
        });
    }

    async save(url: string, checksum: string, buffer: ArrayBuffer): Promise<void> {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(this.storeName, "readwrite");
            const store = transaction.objectStore(this.storeName);
            const request = store.put({ url, checksum, buffer });

            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }

    async clear(): Promise<void> {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(this.storeName, "readwrite");
            const store = transaction.objectStore(this.storeName);
            const request = store.clear();

            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }
}

// Mozilla Firefox Translations Models
class FirefoxBacking extends TranslatorBacking {
    declare registryUrl: string;
    private cache: CacheDB;

    constructor(options?) {
        const registryUrl = "https://raw.githubusercontent.com/mozilla-firefox/firefox/main/services/settings/dumps/main/translations-models.json";
        options = options || {};
        options.registryUrl = options.registryUrl || registryUrl;
        super(options);
        this.cache = new CacheDB("firefox-translations-models");
    }

    async loadModelRegistery() {
        const modelBaseUrl = "https://firefox-settings-attachments.cdn.mozilla.net/";
        const modelFileTypes = ["model", "lex", "vocab", "srcvocab", "trgvocab"];
        const res = await fetch(this.registryUrl, {
            credentials: "omit",
        });
        if (!res.ok) {
            throw new Error(`Failed to fetch Firefox Translations registry: ${res.status}`);
        }

        const { data } = await res.json();
        const releases = new Map<string, any>();

        for (const record of data) {
            if (!record.attachment || !modelFileTypes.includes(record.fileType)) {
                continue;
            }
            const { location, filename, size, hash } = record.attachment;
            const isSupportedModel = filename?.endsWith("intgemm8.bin") || filename?.endsWith("intgemm.alphas.bin");
            if (record.fileType === "model" && !isSupportedModel) {
                continue;
            }

            const key = `${record.fromLang}:${record.toLang}:${record.version}:${record.filter_expression ?? ""}`;
            const group = releases.get(key) ?? {
                from: record.fromLang,
                to: record.toLang,
                version: record.version,
                updated: 0,
                files: {},
            };
            group.files[record.fileType] = {
                name: new URL(location, modelBaseUrl).href,
                size,
                expectedSha256Hash: hash,
            };
            if (record.fileType === "model" && filename?.endsWith("intgemm8.bin")) {
                group.files.config = {
                    ...(group.files.config ?? {}),
                    "gemm-precision": "int8shiftAll",
                };
            }
            group.updated = Math.max(group.updated, record.last_modified ?? 0);
            releases.set(key, group);
        }

        const selected = new Map<string, any>();
        for (const group of releases.values()) {
            const { files } = group;
            if (!files.model || !files.lex || !(files.vocab || (files.srcvocab && files.trgvocab))) {
                continue;
            }

            const pairKey = `${group.from}:${group.to}`;
            const prev = selected.get(pairKey);
            const order = prev ? group.version.localeCompare(prev.version, "en", { numeric: true }) : 1;
            if (!prev || order > 0 || (order === 0 && group.updated > prev.updated)) {
                selected.set(pairKey, group);
            }
        }

        return Array.from(selected.values(), ({ from, to, files }) => ({ from, to, files }));
    }

    async fetch(url: string, checksum: string, extra?: { signal?: AbortSignal }) {
        try {
            const cacheBuffer = await this.cache.load(url, checksum);
            if (cacheBuffer) {
                return cacheBuffer;
            }
        } catch {
            // Fall through to network fetch if IndexedDB cache is unavailable.
        }

        const init: RequestInit = {
            credentials: "omit",
        };
        if (extra?.signal) {
            init.signal = extra.signal;
        }

        const res = await fetch(url, init);
        if (!res.ok) {
            throw new Error(`Failed to fetch Firefox Translations model (${res.status}): ${url}`);
        }

        const buffer = await res.arrayBuffer();
        try {
            await this.cache.save(url, checksum, buffer);
        } catch {
            // Ignore cache write failures and still return the downloaded model.
        }
        return buffer;
    }
}

let translator: LatencyOptimisedTranslator | null = null;
let translateTask: Promise<unknown> = Promise.resolve();

function normalizeLanguage(lang: string): string {
    switch (lang) {
        case "zh":
        case "zh-CN":
            return "zh-Hans";
        case "zh-TW":
            return "zh-Hant";
        default:
            return lang;
    }
}

// Translate
export function bergamotTranslate(text: string, from: string, to: string, html: boolean | null) {
    const task = translateTask.then(async () => {
        translator ??= new LatencyOptimisedTranslator({}, new FirefoxBacking());
        try {
            const result = await translator.translate({
                from: normalizeLanguage(from),
                to: normalizeLanguage(to),
                text,
                html: Boolean(html),
            });
            return result.target.text;
        } catch (error) {
            const failed = translator;
            translator = null;
            await failed?.delete().catch(() => undefined);
            const cause = (error as { cause?: unknown })?.cause;
            if (error instanceof Error && cause instanceof Error && !error.message.includes(cause.message)) {
                throw new Error(`${error.message}: ${cause.message}`, { cause });
            }
            throw error;
        }
    });
    translateTask = task.catch(() => undefined);
    return task;
}

// Clear Cache
export function clearCache() {
    const task = translateTask.then(async () => {
        const active = translator;
        translator = null;
        await active?.delete().catch(() => undefined);
        await new CacheDB("firefox-translations-models").clear();
    });
    translateTask = task.catch(() => undefined);
    return task;
}
