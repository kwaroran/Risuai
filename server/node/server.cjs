const express = require('express');
const app = express();
app.disable('x-powered-by');
function configureTrustProxy(rawValue) {
    if (typeof rawValue !== 'string') {
        return;
    }
    const trimmed = rawValue.trim();
    if (!trimmed) {
        return;
    }
    const lower = trimmed.toLowerCase();
    if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
        return;
    }
    if (/^\d+$/.test(trimmed)) {
        const hops = Number.parseInt(trimmed, 10);
        if (Number.isSafeInteger(hops) && hops > 0) {
            app.set('trust proxy', hops);
        }
        return;
    }
    if (lower === 'true') {
        console.warn('[Server] TRUST_PROXY=true trusts every proxy hop; prefer an explicit hop count (e.g. TRUST_PROXY=1) or IP/CIDR.');
        app.set('trust proxy', true);
        return;
    }
    try {
        app.set('trust proxy', trimmed);
    } catch (error) {
        console.error(`[Server] Invalid TRUST_PROXY value "${trimmed}": ${error?.message || error}`);
        process.exit(1);
    }
}
configureTrustProxy(process.env.TRUST_PROXY);
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Embedded YouTube players refuse to play without the origin
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
});
app.use(dropStalledBodies);
// Express 4 does not catch rejected promises from async handlers; forward them to next()
for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const register = app[method].bind(app);
    app[method] = (path, ...handlers) => register(path, ...handlers.map((handler) =>
        typeof handler === 'function' && handler.length < 4
            ? (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
            : handler
    ));
}
const http = require('http');
const path = require('path');
const net = require('net');
const htmlparser = require('node-html-parser');
const { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } = require('fs');
const fs = require('fs/promises')
const crypto = require('crypto')
const rateLimit = require('express-rate-limit');
const { WebSocketServer } = require('ws');
const {pipeline} = require('stream/promises')
const https = require('https');
const sslPath = path.join(process.cwd(), 'server/node/ssl/certificate');
const hubURL = 'https://sv.risuai.xyz'; 
const openid = require('openid-client');

const MAX_TIMER_MS = 2 ** 31 - 1; // setTimeout fires at once for anything longer

// A wrong value stops the server, so that `500mb` is not silently read as something else
function parsePositiveIntEnv(name, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) {
    const raw = (process.env[name] ?? '').trim();
    if (raw === '') {
        return fallback;
    }
    const parsed = Number(raw);
    if (!/^\d+$/.test(raw) || parsed < min || parsed > max) {
        console.error(`[Server] Invalid ${name} value "${raw}": use digits only, from ${min} to ${max}.`);
        process.exit(1);
    }
    return parsed;
}

function formatByteLimitLabel(bytes) {
    const mib = 1024 * 1024;
    if (bytes >= mib && bytes % mib === 0) {
        return `${bytes / mib} MiB`;
    }
    if (bytes >= mib) {
        return `${(bytes / mib).toFixed(2)} MiB`;
    }
    return `${bytes} bytes`;
}

function resolveBooleanToggle(envName, disableFlag) {
    if (process.argv.includes(disableFlag)) {
        return false;
    }
    const raw = process.env[envName];
    if (typeof raw === 'string') {
        const normalized = raw.trim().toLowerCase();
        if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
            return false;
        }
    }
    return true;
}

/**
 * Storage write mode configuration.
 *
 * - Atomic write mode (default; RISU_ATOMIC_WRITE=true):
 *   Streams `/api/write` uploads directly to a temporary file inside `save/` and atomically
 *   renames it into place only after the full payload is received. Keeps RAM usage low even
 *   for large saves and protects existing saves from network disconnects or server crashes,
 *   but temporarily requires up to 2x the file size of free disk space during an overwrite.
 *
 * - Disk-saving direct mode (RISU_ATOMIC_WRITE=false or CLI flag `--no-atomic-write`):
 *   Intended for hosts with very tight free disk space. Buffers the full upload in memory
 *   before writing directly via `fs.writeFile` so mid-transfer disconnects still cannot
 *   overwrite the existing file, at the cost of higher RAM usage and non-atomic replacement.
 */
function resolveAtomicWriteEnabled() {
    return resolveBooleanToggle('RISU_ATOMIC_WRITE', '--no-atomic-write');
}

/**
 * Atomic write flush (`fsync`) configuration (applies when atomic write mode is enabled).
 *
 * - Flush enabled (default; RISU_WRITE_FLUSH=true):
 *   Calls `fsync` on each temporary file before renaming so full-disk, quota, or delayed-allocation
 *   errors surface before replacing the existing save, and sudden power loss is less likely to lose data.
 *
 * - Flush disabled (RISU_WRITE_FLUSH=false or CLI flag `--no-write-flush`):
 *   Skips per-file `fsync` to speed up bulk small-asset writes on HDDs, SD cards, or NAS/NFS.
 *   Still protects against network disconnects and process crashes via temporary file + atomic rename,
 *   but does not guard against sudden OS/power loss or delayed-allocation flush errors after rename.
 */
function resolveWriteFlushEnabled() {
    return resolveBooleanToggle('RISU_WRITE_FLUSH', '--no-write-flush');
}

const DEFAULT_MAX_WRITE_BYTES = 100 * 1024 * 1024;
const maxWriteBytes = parsePositiveIntEnv('RISU_MAX_WRITE_BYTES', DEFAULT_MAX_WRITE_BYTES, 1024);
const maxWriteBytesLabel = formatByteLimitLabel(maxWriteBytes);
const proxyBodyLimit = '100mb';
const hubProxyBodyLimit = '100mb'; // account sync posts the whole database in one request
const smallJsonBodyLimit = '64kb';
const atomicWriteEnabled = resolveAtomicWriteEnabled();
const writeFlushEnabled = resolveWriteFlushEnabled();
const TEMP_FILE_PREFIX = '.__risu_tmp_';

const BODY_STALL_CHECK_INTERVAL_MS = 5 * 1000;
const BODY_STALL_WINDOW_MS = 60 * 1000;
const BODY_STALL_MIN_BYTES = 16 * 1024;

const MAX_CONCURRENT_READS = parsePositiveIntEnv('RISU_MAX_CONCURRENT_READS', 64);
const MAX_CONCURRENT_WRITES = parsePositiveIntEnv('RISU_MAX_CONCURRENT_WRITES', 16);
const MAX_CONCURRENT_HUB_POSTS = parsePositiveIntEnv('RISU_MAX_CONCURRENT_HUB_POSTS', 4);
const MAX_QUEUED_STORAGE_OPS = parsePositiveIntEnv('RISU_MAX_QUEUED_STORAGE_OPS', 512);
const STORAGE_QUEUE_TIMEOUT_MS = parsePositiveIntEnv('RISU_STORAGE_QUEUE_TIMEOUT_MS', 60000, 1000, MAX_TIMER_MS);
// Longer than for storage: account sync sends up to 10 uploads at once, and each one can take minutes
const HUB_QUEUE_TIMEOUT_MS = parsePositiveIntEnv('RISU_HUB_QUEUE_TIMEOUT_MS', 10 * 60 * 1000, 1000, MAX_TIMER_MS);

const AUTH_FAIL_WINDOW_MS = parsePositiveIntEnv('RISU_AUTH_FAIL_WINDOW_MS', 60 * 1000, 1000);
const AUTH_FAIL_MAX = parsePositiveIntEnv('RISU_AUTH_FAIL_MAX', 30);
const AUTH_FAIL_BLOCK_MS = parsePositiveIntEnv('RISU_AUTH_FAIL_BLOCK_MS', 5 * 60 * 1000, 1000);
const AUTH_FAIL_MAX_TRACKED_IPS = 10000;

const SCRYPT_PREFIX = 'scrypt$';
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };

app.use(express.static(path.join(process.cwd(), 'dist'), {index: false}));

const smallJsonParser = express.json({ limit: smallJsonBodyLimit });
const proxyStreamJobJsonParser = express.json({ limit: '16mb' });
const proxyBodyParsers = [
    express.json({ limit: proxyBodyLimit }),
    express.raw({ type: 'application/octet-stream', limit: proxyBodyLimit }),
    express.text({ limit: proxyBodyLimit }),
];
// A compressed body would still be unpacked after its client has left, outside hubProxyPostLimiter
const hubProxyBodyParser = express.raw({ type: () => true, limit: hubProxyBodyLimit, inflate: false });
const directWriteRawParser = express.raw({ type: 'application/octet-stream', limit: maxWriteBytes });

let password = ''
let knownPublicKeysHashes = []
const knownPublicKeyHashSet = new Set()
const importedPublicKeyCache = new Map()
const authFailureStore = new Map()

const savePath = path.join(process.cwd(), "save")
const normalizedSavePath = path.resolve(savePath)
if(!existsSync(savePath)){
    mkdirSync(savePath)
}

const passwordPath = path.join(process.cwd(), 'save', '__password')
if(existsSync(passwordPath)){
    password = readFileSync(passwordPath, 'utf-8').trim()
}

// One-time token for the first password setup, only shown in the server log
let setupToken = password === '' ? crypto.randomBytes(32).toString('hex') : ''

function isValidSetupToken(token) {
    if (!setupToken || typeof token !== 'string') {
        return false;
    }
    const expected = Buffer.from(setupToken);
    const received = Buffer.from(token);
    return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

function logSetupLink(protocol, port) {
    if (!setupToken) {
        return;
    }
    console.log('[Server] No password is set. Open this link to set it up (replace localhost with your server address if remote):');
    console.log(`[Server] ${protocol}://localhost:${port}/#setup=${setupToken}`);
}

const knownPublicKeysPath = path.join(process.cwd(), 'save', '__known_public_key_hashes.json')
if(existsSync(knownPublicKeysPath)){
    const knownPublicKeysRaw = readFileSync(knownPublicKeysPath, 'utf-8');
    const parsedKeys = JSON.parse(knownPublicKeysRaw);
    if (Array.isArray(parsedKeys)) {
        for (const keyHash of parsedKeys) {
            if (typeof keyHash === 'string' && keyHash !== '' && !knownPublicKeyHashSet.has(keyHash)) {
                knownPublicKeyHashSet.add(keyHash);
                knownPublicKeysHashes.push(keyHash);
            }
        }
    }
}

const authCodePath = path.join(process.cwd(), 'save', '__authcode')
const hexRegex = /^[0-9a-fA-F]+$/;
const PROXY_STREAM_DEFAULT_TIMEOUT_MS = 600000;
const PROXY_STREAM_MAX_TIMEOUT_MS = 3600000;
const PROXY_STREAM_DEFAULT_HEARTBEAT_SEC = 15;
const PROXY_STREAM_HEARTBEAT_MIN_SEC = 5;
const PROXY_STREAM_HEARTBEAT_MAX_SEC = 60;
const PROXY_STREAM_GC_INTERVAL_MS = 60000;
const PROXY_STREAM_DONE_GRACE_MS = 30000;
const PROXY_STREAM_MAX_ACTIVE_JOBS = 64;
const PROXY_STREAM_MAX_PENDING_EVENTS = 512;
const PROXY_STREAM_MAX_PENDING_BYTES = 2 * 1024 * 1024;
const PROXY_STREAM_MAX_BODY_BASE64_BYTES = 8 * 1024 * 1024;
const proxyStreamJobs = new Map();
const proxyRouteLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: parsePositiveIntEnv('RISU_PROXY_RATE_LIMIT', 2000),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many proxy requests. Please retry shortly.' }
});
// With account sync, every image and every migrated asset is one request
const hubProxyRouteLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: parsePositiveIntEnv('RISU_HUB_PROXY_RATE_LIMIT', 2000),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many hub proxy requests. Please retry shortly.' }
});
const authRouteLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: parsePositiveIntEnv('RISU_AUTH_CHECK_RATE_LIMIT', 120),
    // Logged-in devices must not be limited by others that share their IP
    skip: async (req, res) => {
        if (await isAuthorizedJwtHeader(req.headers['risu-auth'])) {
            if (res?.locals) {
                res.locals.authenticated = true;
            }
            return true;
        }
        return false;
    },
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please retry shortly.' }
});
const cryptoRouteLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: parsePositiveIntEnv('RISU_CRYPTO_RATE_LIMIT', 60),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please retry shortly.' }
});
const loginRouteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait and try again later.' }
});

function getClientIp(req) {
    // WebSocket upgrades reach us as raw requests, so apply Express's trust proxy setting to them here
    const ip = 'ip' in req
        ? req.ip
        : Reflect.get(app.request, 'ip', { app, headers: req.headers, socket: req.socket });
    return ip || req.socket?.remoteAddress || 'unknown';
}

function markCloseIfIncomplete(req, res) {
    if (req && !req.complete && !res.headersSent) {
        res.setHeader('Connection', 'close');
    }
}

/**
 * Closes the connection when a request body stops arriving. The server has no total time limit
 * for requests, because a large save can take long on a slow network, so progress is checked instead.
 */
function dropStalledBodies(req, res, next) {
    const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length']) > 0;
    if (!hasBody) {
        next();
        return;
    }
    const socket = req.socket;
    let lastBytesRead = socket.bytesRead;
    let flowingMs = 0;
    let flowingBytes = 0;
    const stop = () => clearInterval(timer);
    const timer = setInterval(() => {
        // An early answer does not end the request: its body can still trickle in and hold the connection
        if (req.complete || socket.destroyed) {
            stop();
            return;
        }
        const received = socket.bytesRead - lastBytesRead;
        lastBytesRead = socket.bytesRead;
        // Only count elapsed time while the server is actively reading, not while queued or paused on backpressure
        if (!req.readableFlowing) {
            flowingMs = 0;
            flowingBytes = 0;
            return;
        }
        flowingBytes += received;
        flowingMs += BODY_STALL_CHECK_INTERVAL_MS;
        if (flowingBytes >= BODY_STALL_MIN_BYTES) {
            flowingMs = 0;
            flowingBytes = 0;
            return;
        }
        if (flowingMs >= BODY_STALL_WINDOW_MS) {
            stop();
            socket.destroy();
        }
    }, BODY_STALL_CHECK_INTERVAL_MS);
    timer.unref();
    req.once('close', stop);
    next();
}

function isAuthIpBlocked(ip) {
    const entry = authFailureStore.get(ip);
    if (!entry) {
        return 0;
    }
    const now = Date.now();
    if (entry.blockedUntil > now) {
        return Math.ceil((entry.blockedUntil - now) / 1000);
    }
    if (entry.blockedUntil > 0 && entry.blockedUntil <= now) {
        entry.blockedUntil = 0;
    }
    return 0;
}

function recordAuthFailure(ip) {
    const now = Date.now();
    let entry = authFailureStore.get(ip);
    if (!entry) {
        if (authFailureStore.size >= AUTH_FAIL_MAX_TRACKED_IPS) {
            const oldestIp = authFailureStore.keys().next().value;
            if (oldestIp !== undefined) {
                authFailureStore.delete(oldestIp);
            }
        }
        entry = { timestamps: [], blockedUntil: 0, lastSeen: now };
        authFailureStore.set(ip, entry);
    }
    entry.lastSeen = now;
    if (entry.blockedUntil > now) {
        return;
    }
    const cutoff = now - AUTH_FAIL_WINDOW_MS;
    while (entry.timestamps.length > 0 && entry.timestamps[0] < cutoff) {
        entry.timestamps.shift();
    }
    entry.timestamps.push(now);
    if (entry.timestamps.length >= AUTH_FAIL_MAX) {
        entry.blockedUntil = now + AUTH_FAIL_BLOCK_MS;
        entry.timestamps = [];
    }
}

function pruneAuthFailureStore() {
    const now = Date.now();
    const cutoff = now - AUTH_FAIL_WINDOW_MS;
    for (const [ip, entry] of authFailureStore.entries()) {
        if (entry.blockedUntil > now) {
            continue;
        }
        while (entry.timestamps.length > 0 && entry.timestamps[0] < cutoff) {
            entry.timestamps.shift();
        }
        if (entry.timestamps.length === 0 && entry.blockedUntil <= now) {
            authFailureStore.delete(ip);
        }
    }
}

function createConcurrencyLimiter({ maxConcurrent, maxQueued, queueTimeoutMs, label }) {
    let active = 0;
    const queue = [];

    const drainNext = () => {
        while (active < maxConcurrent && queue.length > 0) {
            const waiter = queue.shift();
            if (!waiter || waiter.cancelled) {
                continue;
            }
            waiter.grant();
        }
    };

    return (req, res, next) => {
        // 'close' has already fired for a client that left during auth, so its slot would never be released
        const isGone = () => req.aborted || res.destroyed || res.writableEnded;
        if (isGone()) {
            return;
        }

        const attachSlot = () => {
            active += 1;
            let released = false;
            const release = () => {
                if (released) {
                    return;
                }
                released = true;
                active = Math.max(0, active - 1);
                drainNext();
            };
            // A handler that goes on working after the client has left sets res.locals.pendingWork
            const releaseWhenDone = () => Promise.resolve(res.locals.pendingWork).then(release, release);
            res.once('finish', releaseWhenDone);
            res.once('close', releaseWhenDone);
            next();
        };

        if (active < maxConcurrent) {
            attachSlot();
            return;
        }

        if (queue.length >= maxQueued) {
            markCloseIfIncomplete(req, res);
            res.status(503).send({ error: `Server ${label} queue is busy. Please retry shortly.` });
            return;
        }

        const waiter = {
            cancelled: false,
            timer: null,
            grant: () => {
                if (waiter.cancelled) {
                    return;
                }
                waiter.cancelled = true;
                clearTimeout(waiter.timer);
                res.off('close', onAbort);
                if (isGone()) {
                    drainNext();
                    return;
                }
                attachSlot();
            }
        };

        const onAbort = () => {
            if (waiter.cancelled) {
                return;
            }
            waiter.cancelled = true;
            clearTimeout(waiter.timer);
            const idx = queue.indexOf(waiter);
            if (idx !== -1) {
                queue.splice(idx, 1);
            }
        };

        waiter.timer = setTimeout(() => {
            if (waiter.cancelled) {
                return;
            }
            waiter.cancelled = true;
            res.off('close', onAbort);
            const idx = queue.indexOf(waiter);
            if (idx !== -1) {
                queue.splice(idx, 1);
            }
            if (!res.headersSent) {
                markCloseIfIncomplete(req, res);
                res.status(503).send({ error: `Server ${label} queue timed out. Please retry shortly.` });
            }
        }, queueTimeoutMs);

        res.once('close', onAbort);
        queue.push(waiter);
    };
}

const storageReadLimiter = createConcurrencyLimiter({
    maxConcurrent: MAX_CONCURRENT_READS,
    maxQueued: MAX_QUEUED_STORAGE_OPS,
    queueTimeoutMs: STORAGE_QUEUE_TIMEOUT_MS,
    label: 'storage read',
});

const storageWriteLimiter = createConcurrencyLimiter({
    maxConcurrent: MAX_CONCURRENT_WRITES,
    maxQueued: MAX_QUEUED_STORAGE_OPS,
    queueTimeoutMs: STORAGE_QUEUE_TIMEOUT_MS,
    label: 'storage write',
});

// POST /hub-proxy/* needs no login and keeps up to 100 MiB in memory until the hub has answered
const hubProxyPostLimiter = createConcurrencyLimiter({
    maxConcurrent: MAX_CONCURRENT_HUB_POSTS,
    maxQueued: 32,
    queueTimeoutMs: HUB_QUEUE_TIMEOUT_MS,
    label: 'hub proxy',
});

function timingSafeStringEqual(a, b) {
    const hashA = crypto.createHash('sha256').update(a, 'utf-8').digest();
    const hashB = crypto.createHash('sha256').update(b, 'utf-8').digest();
    return crypto.timingSafeEqual(hashA, hashB) && a.length === b.length;
}

function scryptAsync(secret, salt) {
    return new Promise((resolve, reject) => {
        crypto.scrypt(secret, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS, (err, derivedKey) => {
            if (err) {
                reject(err);
                return;
            }
            resolve(derivedKey);
        });
    });
}

async function hashPasswordScrypt(input) {
    const normalized = input.trim();
    const salt = crypto.randomBytes(16).toString('hex');
    const derivedKey = await scryptAsync(normalized, salt);
    return `${SCRYPT_PREFIX}${salt}$${derivedKey.toString('hex')}`;
}

async function verifyStoredPassword(candidate, stored) {
    const normalizedCandidate = candidate.trim();
    const normalizedStored = stored.trim();
    if (normalizedStored.startsWith(SCRYPT_PREFIX)) {
        const parts = normalizedStored.split('$');
        if (parts.length !== 3 || !parts[1] || !parts[2] || parts[2].length % 2 !== 0 || !isHex(parts[2])) {
            return { valid: false, needsMigration: false };
        }
        const expected = Buffer.from(parts[2], 'hex');
        const derived = await scryptAsync(normalizedCandidate, parts[1]);
        const valid = expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
        return { valid, needsMigration: false };
    }
    const valid = timingSafeStringEqual(normalizedCandidate, normalizedStored);
    return { valid, needsMigration: valid };
}

function isValidEcP256Jwk(jwk) {
    return Boolean(
        jwk
        && typeof jwk === 'object'
        && !Array.isArray(jwk)
        && jwk.kty === 'EC'
        && jwk.crv === 'P-256'
        && typeof jwk.x === 'string'
        && jwk.x.length > 0
        && typeof jwk.y === 'string'
        && jwk.y.length > 0
    );
}

async function importEcP256PublicKey(jwk) {
    return await crypto.subtle.importKey(
        'jwk',
        jwk,
        {
            name: 'ECDSA',
            namedCurve: 'P-256',
        },
        false,
        ['verify']
    );
}

async function renameWithRetry(tempPath, targetPath) {
    const retryableCodes = new Set(['EPERM', 'EBUSY', 'EACCES']);
    const maxAttempts = 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            await fs.rename(tempPath, targetPath);
            return;
        } catch (error) {
            if (!retryableCodes.has(error?.code) || attempt === maxAttempts - 1) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 20 * (2 ** attempt)));
        }
    }
}

async function writeBufferAtomically(targetPath, data, options) {
    const dir = path.dirname(targetPath);
    const tempPath = path.join(dir, `${TEMP_FILE_PREFIX}${crypto.randomUUID()}`);
    const writeOptions = typeof options === 'string'
        ? { encoding: options, flush: true }
        : { ...(options || {}), flush: true };
    try {
        await fs.writeFile(tempPath, data, writeOptions);
        await renameWithRetry(tempPath, targetPath);
    } catch (error) {
        await fs.rm(tempPath, { force: true }).catch(() => {});
        throw error;
    }
}

// Runs tasks one at a time, in call order. A failed task does not stop the next one.
function createTaskQueue() {
    let last = Promise.resolve();
    return (task) => {
        const result = last.then(task);
        last = result.catch(() => {});
        return result;
    };
}

const runKeyFileTask = createTaskQueue();
const runPasswordSetupTask = createTaskQueue();

// Saves the key before accepting it, so a device that sees a successful login stays logged in after a restart
function registerPublicKeyHash(pubKeyHash) {
    return runKeyFileTask(async () => {
        if (knownPublicKeyHashSet.has(pubKeyHash)) {
            return;
        }
        const nextHashes = [...knownPublicKeysHashes, pubKeyHash];
        await writeBufferAtomically(
            knownPublicKeysPath,
            JSON.stringify(nextHashes),
            { encoding: 'utf-8', mode: 0o600 }
        );
        knownPublicKeysHashes = nextHashes;
        knownPublicKeyHashSet.add(pubKeyHash);
    });
}

async function cleanupStaleTempFiles() {
    try {
        const entries = await fs.readdir(savePath);
        await Promise.all(
            entries
                .filter((entry) => entry.startsWith(TEMP_FILE_PREFIX))
                .map((entry) => fs.rm(path.join(savePath, entry), { force: true }).catch(() => {}))
        );
    } catch (error) {
        console.warn('[Storage] Failed to clean up stale temp files:', error?.message || error);
    }
}

function resolveStorageFilePath(filePath) {
    if (typeof filePath !== 'string' || filePath.trim() === '') {
        return { ok: false, error: 'File path required' };
    }
    const normalizedFilePath = filePath.trim();
    if (!isHex(normalizedFilePath)) {
        return { ok: false, error: 'Invalid Path' };
    }
    const storageFilePath = path.resolve(normalizedSavePath, normalizedFilePath);
    if (!storageFilePath.startsWith(`${normalizedSavePath}${path.sep}`)) {
        return { ok: false, error: 'Invalid Path' };
    }
    return { ok: true, normalizedFilePath, storageFilePath };
}

function streamRequestToFile(req, tempPath, maxBytes) {
    return new Promise((resolve, reject) => {
        if (req.aborted || req.destroyed) {
            const err = new Error('Storage upload aborted before completion');
            err.code = 'UPLOAD_ABORTED';
            reject(err);
            return;
        }

        // When flush is enabled, a full disk or quota is reported before the temp file replaces the good save
        const writeStream = createWriteStream(tempPath, { flush: writeFlushEnabled });
        let bytesWritten = 0;
        let sawEnd = Boolean(req.readableEnded);
        let finished = false;
        let settled = false;

        const cleanupListeners = () => {
            req.off('data', onData);
            req.off('end', onEnd);
            req.off('aborted', onAbort);
            req.off('close', onClose);
            req.off('error', onReqError);
            writeStream.off('drain', onDrain);
            writeStream.off('error', onWriteError);
            writeStream.off('finish', onFinish);
            writeStream.off('close', onWriteClose);
        };

        const fail = (err) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanupListeners();
            req.pause();
            if (writeStream.closed || writeStream.destroyed) {
                reject(err);
                return;
            }
            writeStream.on('error', () => {});
            writeStream.once('close', () => reject(err));
            writeStream.destroy();
        };

        const onData = (chunk) => {
            if (settled) {
                return;
            }
            bytesWritten += chunk.length;
            if (bytesWritten > maxBytes) {
                const err = new Error(`Storage writes are limited to ${maxWriteBytesLabel}.`);
                err.code = 'PAYLOAD_TOO_LARGE';
                err.length = bytesWritten;
                fail(err);
                return;
            }
            if (!writeStream.write(chunk)) {
                req.pause();
            }
        };

        const onDrain = () => {
            if (!settled) {
                req.resume();
            }
        };

        const onEnd = () => {
            sawEnd = true;
            if (!settled) {
                writeStream.end();
            }
        };

        const onAbort = () => {
            const err = new Error('Storage upload aborted before completion');
            err.code = 'UPLOAD_ABORTED';
            fail(err);
        };

        const onClose = () => {
            if (!sawEnd && !settled) {
                onAbort();
            }
        };

        const onReqError = (err) => {
            fail(err);
        };

        const onWriteError = (err) => {
            fail(err);
        };

        const onFinish = () => {
            if (settled) {
                return;
            }
            if (!sawEnd || req.aborted || !req.complete) {
                onAbort();
                return;
            }
            finished = true;
        };

        // 'finish' comes before the file is flushed and closed, and both can still fail
        const onWriteClose = () => {
            if (settled) {
                return;
            }
            if (!finished) {
                fail(new Error('Storage file closed before the upload was written'));
                return;
            }
            settled = true;
            cleanupListeners();
            resolve(bytesWritten);
        };

        req.on('data', onData);
        req.on('end', onEnd);
        req.on('aborted', onAbort);
        req.on('close', onClose);
        req.on('error', onReqError);
        writeStream.on('drain', onDrain);
        writeStream.on('error', onWriteError);
        writeStream.on('finish', onFinish);
        writeStream.on('close', onWriteClose);

        if (sawEnd) {
            writeStream.end();
        }
    });
}

function isHex(str) {
    return hexRegex.test(str.toUpperCase().trim());
}

async function hashJSON(json){
    const hash = crypto.createHash('sha256');
    hash.update(JSON.stringify(json));
    return hash.digest('hex');
}

function normalizeAuthHeader(authHeader) {
    if (Array.isArray(authHeader)) {
        return authHeader[0] || '';
    }
    return typeof authHeader === 'string' ? authHeader : '';
}

async function verifyJwtHeader(authHeader) {
    try {
        const normalized = normalizeAuthHeader(authHeader);
        if (!normalized) {
            return { ok: false, status: 400, error: 'No auth header', log: 'No auth header' };
        }

        const parts = normalized.split('.');
        if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
            return { ok: false, status: 400, error: 'Invalid auth header', log: 'Invalid auth header' };
        }

        const [jsonHeaderB64, jsonPayloadB64, signatureB64] = parts;

        let jsonHeader;
        let jsonPayload;
        try {
            jsonHeader = JSON.parse(Buffer.from(jsonHeaderB64, 'base64url').toString('utf-8'));
            jsonPayload = JSON.parse(Buffer.from(jsonPayloadB64, 'base64url').toString('utf-8'));
        } catch {
            return { ok: false, status: 400, error: 'Invalid auth header', log: 'Malformed JWT JSON' };
        }

        if (!jsonHeader || jsonHeader.alg !== 'ES256') {
            return { ok: false, status: 400, error: 'Unsupported Algorithm', log: 'Unsupported algorithm' };
        }

        const now = Math.floor(Date.now() / 1000);
        if (typeof jsonPayload?.exp !== 'number' || !Number.isFinite(jsonPayload.exp) || jsonPayload.exp < now) {
            return { ok: false, status: 400, error: 'Token Expired', log: 'Token expired' };
        }

        if (!isValidEcP256Jwk(jsonPayload.pub)) {
            return { ok: false, status: 400, error: 'Unknown Public Key', log: 'Invalid public key in token' };
        }

        const pubKeyHash = await hashJSON(jsonPayload.pub);
        if (!knownPublicKeyHashSet.has(pubKeyHash)) {
            return { ok: false, status: 400, error: 'Unknown Public Key', log: 'Unknown public key' };
        }

        let cryptoKey = importedPublicKeyCache.get(pubKeyHash);
        if (!cryptoKey) {
            cryptoKey = await importEcP256PublicKey(jsonPayload.pub);
            importedPublicKeyCache.set(pubKeyHash, cryptoKey);
        }

        const signature = Buffer.from(signatureB64, 'base64url');
        const isValid = await crypto.subtle.verify(
            {
                name: 'ECDSA',
                hash: { name: 'SHA-256' },
            },
            cryptoKey,
            signature,
            Buffer.from(`${jsonHeaderB64}.${jsonPayloadB64}`)
        );

        if (!isValid) {
            return { ok: false, status: 400, error: 'Invalid Signature', log: 'Invalid signature' };
        }

        return { ok: true, pubKeyHash };
    } catch (error) {
        console.log(error);
        return { ok: false, status: 500, error: 'Internal Server Error' };
    }
}

async function isAuthorizedJwtHeader(authHeader) {
    const result = await verifyJwtHeader(authHeader);
    return result.ok;
}

function getRequestTimeoutMs(timeoutHeader) {
    const raw = Array.isArray(timeoutHeader) ? timeoutHeader[0] : timeoutHeader;
    if (!raw) {
        return null;
    }
    const timeoutMs = Number.parseInt(raw, 10);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return null;
    }
    return timeoutMs;
}

function createTimeoutController(timeoutMs) {
    if (!timeoutMs) {
        return {
            signal: undefined,
            cleanup: () => {}
        };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    return {
        signal: controller.signal,
        cleanup: () => clearTimeout(timer)
    };
}

function normalizeProxyStreamTimeoutMs(timeoutMs) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return PROXY_STREAM_DEFAULT_TIMEOUT_MS;
    }
    const parsed = Math.max(1, Math.floor(timeoutMs));
    return Math.min(PROXY_STREAM_MAX_TIMEOUT_MS, parsed);
}

function normalizeHeartbeatSec(heartbeatSec) {
    if (!Number.isFinite(heartbeatSec)) {
        return PROXY_STREAM_DEFAULT_HEARTBEAT_SEC;
    }
    const parsed = Math.floor(heartbeatSec);
    return Math.min(PROXY_STREAM_HEARTBEAT_MAX_SEC, Math.max(PROXY_STREAM_HEARTBEAT_MIN_SEC, parsed));
}

function isPrivateIPv4Host(hostname) {
    const parts = hostname.split('.');
    if (parts.length !== 4) {
        return false;
    }
    const octets = parts.map((part) => Number.parseInt(part, 10));
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        return false;
    }
    const [a, b] = octets;
    if (a === 10) {
        return true;
    }
    if (a === 127) {
        return true;
    }
    if (a === 0) {
        return true;
    }
    if (a === 192 && b === 168) {
        return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
        return true;
    }
    if (a === 169 && b === 254) {
        return true;
    }
    return false;
}

function isLocalNetworkHost(hostname) {
    if (typeof hostname !== 'string' || hostname.trim() === '') {
        return false;
    }

    const normalizedHost = hostname.toLowerCase().replace(/\.$/, '').split('%')[0];
    if (normalizedHost === 'localhost' || normalizedHost === '::1' || normalizedHost.endsWith('.local')) {
        return true;
    }

    if (net.isIP(normalizedHost) === 4) {
        return isPrivateIPv4Host(normalizedHost);
    }

    if (net.isIP(normalizedHost) === 6) {
        if (normalizedHost.startsWith('::ffff:')) {
            const mapped = normalizedHost.substring(7);
            return net.isIP(mapped) === 4 && isPrivateIPv4Host(mapped);
        }
        if (normalizedHost.startsWith('fc') || normalizedHost.startsWith('fd')) {
            return true;
        }
        if (/^fe[89ab]/.test(normalizedHost)) {
            return true;
        }
        return normalizedHost === '::1';
    }

    return false;
}

function sanitizeTargetUrl(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return null;
    }
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        if (!isLocalNetworkHost(parsed.hostname)) {
            return null;
        }
        parsed.username = '';
        parsed.password = '';
        return parsed.toString();
    } catch {
        return null;
    } // lgtm[js/request-forgery]
}

const STRIPPED_FORWARD_HEADERS = new Set([
    'risu-auth',
    'risu-timeout-ms',
    'host',
    'connection',
    'content-length',
]);

function normalizeForwardHeaders(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return {};
    }
    const normalized = {};
    for (const [key, value] of Object.entries(input)) {
        if (typeof key !== 'string' || typeof value !== 'string') {
            continue;
        }
        const lowerKey = key.toLowerCase();
        if (STRIPPED_FORWARD_HEADERS.has(lowerKey)) {
            continue;
        }
        normalized[lowerKey] = value;
    }
    return normalized;
}

function getProxyTargetUrl(req) {
    if (req.headers['risu-url']) {
        const raw = Array.isArray(req.headers['risu-url']) ? req.headers['risu-url'][0] : req.headers['risu-url'];
        try {
            const url = decodeURIComponent(raw);
            if (!url) {
                return { ok: false, error: 'URL has no param' };
            }
            return { ok: true, url };
        } catch {
            return { ok: false, error: 'Invalid URL encoding' };
        }
    }
    const queryUrl = typeof req.query.url === 'string' ? req.query.url : '';
    if (!queryUrl) {
        return { ok: false, error: 'URL has no param' };
    }
    return { ok: true, url: queryUrl };
}

/**
 * Headers for the target of /proxy and /proxy2. A caller without `risu-header` has its own request
 * headers passed on, except for the login token and the others that are only meant for this server.
 */
function getProxyTargetHeaders(req) {
    if (req.headers['risu-header']) {
        const raw = Array.isArray(req.headers['risu-header']) ? req.headers['risu-header'][0] : req.headers['risu-header'];
        let parsed;
        try {
            parsed = JSON.parse(decodeURIComponent(raw));
        } catch {
            return { ok: false, error: 'Invalid risu-header' };
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, error: 'Invalid risu-header' };
        }
        return { ok: true, headers: parsed };
    }
    const headers = normalizeForwardHeaders(req.headers);
    delete headers['cookie'];
    delete headers['transfer-encoding'];
    for (const key of Object.keys(headers)) {
        if (key.startsWith('risu-')) {
            delete headers[key];
        }
    }
    return { ok: true, headers };
}

function normalizeProxyResponseHeaders(headers) {
    const normalized = {};
    for (const [key, value] of Object.entries(headers || {})) {
        if (value === undefined) {
            continue;
        }
        normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    return normalized;
}

function requestLocalTargetStream(targetUrl, arg) {
    return new Promise((resolve, reject) => {
        const parsedUrl = new URL(targetUrl);
        const client = parsedUrl.protocol === 'https:' ? https : http;
        const headers = normalizeForwardHeaders(arg.headers);
        if (!headers['host']) {
            headers['host'] = parsedUrl.host;
        }
        if (arg.bodyBuffer && !headers['content-length']) {
            headers['content-length'] = String(arg.bodyBuffer.length);
        }

        let settled = false;
        let cleanupAbort = () => {};
        const finishReject = (error) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanupAbort();
            reject(error);
        };

        const req = client.request(parsedUrl, {
            method: arg.method,
            headers
        }, (res) => {
            if (settled) {
                res.destroy();
                return;
            }
            settled = true;
            cleanupAbort();
            resolve({
                status: res.statusCode || 502,
                headers: normalizeProxyResponseHeaders(res.headers),
                body: res
            });
        });

        req.on('error', (error) => {
            finishReject(error);
        });

        req.setTimeout(arg.timeoutMs, () => {
            req.destroy(new Error(`Upstream request timed out after ${arg.timeoutMs}ms`));
        });

        if (arg.signal) {
            const onAbort = () => {
                const abortError = new Error('Proxy stream job aborted');
                abortError.name = 'AbortError';
                req.destroy(abortError);
            };
            if (arg.signal.aborted) {
                onAbort();
                return;
            }
            arg.signal.addEventListener('abort', onAbort, { once: true });
            cleanupAbort = () => arg.signal.removeEventListener('abort', onAbort);
        }

        if (arg.bodyBuffer && arg.method !== 'GET' && arg.method !== 'HEAD') {
            req.write(arg.bodyBuffer);
        }
        req.end();
    });
}

function createProxyStreamJob(arg) {
    const jobId = crypto.randomUUID();
    const timeoutMs = normalizeProxyStreamTimeoutMs(Number(arg.timeoutMs));
    const heartbeatSec = normalizeHeartbeatSec(arg.heartbeatSec);
    const controller = new AbortController();
    const createdAt = Date.now();
    const job = {
        id: jobId,
        createdAt,
        updatedAt: createdAt,
        done: false,
        cleanupAt: 0,
        clients: new Set(),
        pendingEvents: [],
        pendingBytes: 0,
        abortController: controller,
        deadlineAt: createdAt + timeoutMs,
        heartbeatSec,
        timeoutMs // lgtm[js/request-forgery]
    };
    proxyStreamJobs.set(jobId, job);
    return job;
}

function pushJobEvent(job, event) {
    job.updatedAt = Date.now();
    const text = JSON.stringify(event);
    if (job.clients.size === 0) {
        job.pendingEvents.push(text);
        job.pendingBytes += Buffer.byteLength(text);
        while (
            job.pendingEvents.length > PROXY_STREAM_MAX_PENDING_EVENTS
            || job.pendingBytes > PROXY_STREAM_MAX_PENDING_BYTES
        ) {
            const removed = job.pendingEvents.shift();
            if (!removed) {
                break;
            }
            job.pendingBytes -= Buffer.byteLength(removed);
        }
        return;
    }
    for (const client of job.clients) {
        if (client.readyState === client.OPEN) {
            client.send(text);
        }
    }
}

function markJobDone(job) {
    if (job.done) {
        return;
    }
    job.done = true;
    job.cleanupAt = Date.now() + PROXY_STREAM_DONE_GRACE_MS;
}

function cleanupJob(jobId) {
    const job = proxyStreamJobs.get(jobId);
    if (!job) {
        return;
    }
    for (const client of job.clients) {
        try {
            client.close();
        } catch {
            // ignore
        }
    }
    proxyStreamJobs.delete(jobId);
}

async function runProxyStreamJob(job, arg) {
    const targetUrl = sanitizeTargetUrl(arg.targetUrl);
    if (!targetUrl) {
        pushJobEvent(job, {
            type: 'error',
            status: 400,
            message: 'Blocked non-local target URL'
        });
        markJobDone(job);
        return;
    }

    const headers = normalizeForwardHeaders(arg.headers);
    if (!headers['x-forwarded-for']) {
        headers['x-forwarded-for'] = arg.clientIp;
    }
    const bodyBuffer = arg.bodyBase64 ? Buffer.from(arg.bodyBase64, 'base64') : undefined;

    try {
        const upstreamResponse = await requestLocalTargetStream(targetUrl, {
            method: arg.method,
            headers,
            bodyBuffer,
            timeoutMs: job.timeoutMs,
            signal: job.abortController.signal
        });

        const filteredHeaders = {};
        for (const [key, value] of Object.entries(upstreamResponse.headers)) {
            if (key === 'content-security-policy' || key === 'content-security-policy-report-only' || key === 'clear-site-data') {
                continue;
            }
            filteredHeaders[key] = value;
        }

        pushJobEvent(job, {
            type: 'upstream_headers',
            status: upstreamResponse.status,
            headers: filteredHeaders
        });

        if (upstreamResponse.body) {
            for await (const value of upstreamResponse.body) {
                if (job.abortController.signal.aborted) {
                    break;
                }
                if (value && value.length > 0) {
                    pushJobEvent(job, {
                        type: 'chunk',
                        dataBase64: Buffer.from(value).toString('base64')
                    });
                }
            }
        }
        pushJobEvent(job, { type: 'done' });
        markJobDone(job);
    } catch (error) {
        const message = error?.name === 'AbortError' ? 'Proxy stream job aborted' : `${error}`;
        pushJobEvent(job, {
            type: 'error',
            status: 504,
            message
        });
        markJobDone(job);
    }
}

async function forwardUpstreamResponse(originalResponse, res) {
    const head = new Headers(originalResponse.headers);
    head.delete('content-security-policy');
    head.delete('content-security-policy-report-only');
    head.delete('clear-site-data');
    head.delete('Cache-Control');
    head.delete('Content-Encoding');

    const contentType = (head.get('content-type') || '').toLowerCase();
    const isSSE = contentType.includes('text/event-stream');
    if (isSSE) {
        head.set('Cache-Control', 'no-cache, no-transform');
        head.set('Connection', 'keep-alive');
        head.set('X-Accel-Buffering', 'no');
        head.delete('content-length');
    }

    const headObj = {};
    for (const [k, v] of head) {
        headObj[k] = v;
    }

    res.header(headObj);
    res.status(originalResponse.status);

    if (!originalResponse.body) {
        res.end();
        return;
    }

    if (!isSSE) {
        await pipeline(originalResponse.body, res);
        return;
    }

    const reader = originalResponse.body.getReader();

    const onClose = () => {
        reader.cancel().catch(() => {});
    };
    res.on('close', onClose);

    if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
    }

    try {
        while (!res.writableEnded) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            if (value && value.length > 0) {
                res.write(Buffer.from(value));
            }
        }
    } catch (error) {
        if (!res.writableEnded) {
            throw error;
        }
    } finally {
        res.off('close', onClose);
        if (!res.writableEnded) {
            res.end();
        }
    }
}

app.get('/', async (req, res, next) => {

    const clientIP = getClientIp(req);
    const timestamp = new Date().toISOString();
    console.log(`[Server] ${timestamp} | Connection from: ${clientIP}`);
    
    try {
        const mainIndex = await fs.readFile(path.join(process.cwd(), 'dist', 'index.html'))
        const root = htmlparser.parse(mainIndex)
        const head = root.querySelector('head')
        const legalConfigured = process.env.VITE_RISU_LEGAL_CONFIGURED?.trim().toUpperCase() === 'TRUE';
        head.innerHTML = `<script>globalThis.__NODE__ = true;globalThis.__RISU_LEGAL_CONFIGURED__ = ${legalConfigured}</script>` + head.innerHTML
        
        res.send(root.toString())
    } catch (error) {
        console.log(error)
        next(error)
    }
})

async function checkAuth(req, res, returnOnlyStatus = false){
    if (res.locals?.authenticated) {
        return true;
    }

    // Verify before looking at the IP: several users can share one address, and a valid token must always pass
    const result = await verifyJwtHeader(req.headers['risu-auth']);
    if (!result.ok) {
        const clientIp = getClientIp(req);
        const retryAfterSec = isAuthIpBlocked(clientIp);
        if (retryAfterSec > 0) {
            if (returnOnlyStatus) {
                return false;
            }
            markCloseIfIncomplete(req, res);
            res.setHeader('Retry-After', String(retryAfterSec));
            res.status(429).send({
                error: 'Too many authentication failures. Please retry later.'
            });
            return false;
        }
        if (result.log) {
            console.log(result.log);
        }
        recordAuthFailure(clientIp);
        if (returnOnlyStatus) {
            return false;
        }
        markCloseIfIncomplete(req, res);
        res.status(result.status).send({
            error: result.error
        });
        return false;
    }

    if (res.locals) {
        res.locals.authenticated = true;
    }
    return true;
}

async function requireAuth(req, res, next) {
    if (!await checkAuth(req, res)) {
        return;
    }
    next();
}

const reverseProxyFunc = async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    
    const resolvedUrl = getProxyTargetUrl(req);
    if (!resolvedUrl.ok) {
        res.status(400).send({
            error: resolvedUrl.error
        });
        return;
    }
    const urlParam = resolvedUrl.url;

    const resolvedHeaders = getProxyTargetHeaders(req);
    if (!resolvedHeaders.ok) {
        res.status(400).send({
            error: resolvedHeaders.error
        });
        return;
    }
    const header = resolvedHeaders.headers;
    if(!header['x-forwarded-for']){
        header['x-forwarded-for'] = req.ip
    }

    if(req.headers['authorization']?.startsWith('X-SERVER-REGISTER')){
        if(!existsSync(authCodePath)){
            delete header['authorization']
        }
        else{
            const authCode = await fs.readFile(authCodePath, {
                encoding: 'utf-8'
            })
            header['authorization'] = `Bearer ${authCode}`
        }
    }
    const timeoutMs = getRequestTimeoutMs(req.headers['risu-timeout-ms']);
    const timeout = createTimeoutController(timeoutMs);
    let originalResponse;
    try {
        // make request to original server
        originalResponse = await fetch(urlParam, {
            method: req.method,
            headers: header,
            body: JSON.stringify(req.body),
            signal: timeout.signal
        });
        // get response body as stream
        const originalBody = originalResponse.body;
        // get response headers
        const head = new Headers(originalResponse.headers);
        head.delete('content-security-policy');
        head.delete('content-security-policy-report-only');
        head.delete('clear-site-data');
        head.delete('Cache-Control');
        head.delete('Content-Encoding');
        const headObj = {};
        for (let [k, v] of head) {
            headObj[k] = v;
        }
        // send response headers to client
        res.header(headObj);
        // send response status to client
        res.status(originalResponse.status);
        // fetch gives a null body for 204, 205 and 304; there is nothing to pipe
        if (!originalResponse.body) {
            res.end();
            return;
        }
        // send response body to client
        await pipeline(originalResponse.body, res);

    }
    catch (err) {
        if (err?.name === 'AbortError') {
            if (!res.headersSent) {
                res.status(504).send({
                    error: timeoutMs
                        ? `Proxy request timed out after ${timeoutMs}ms`
                        : 'Proxy request aborted'
                });
            } else {
                res.end();
            }
            return;
        }
        next(err);
        return;
    } finally {
        timeout.cleanup();
    }
}

const reverseProxyFunc_get = async (req, res, next) => {
    if(!await checkAuth(req, res)){
        return;
    }
    
    const resolvedUrl = getProxyTargetUrl(req);
    if (!resolvedUrl.ok) {
        res.status(400).send({
            error: resolvedUrl.error
        });
        return;
    }
    const urlParam = resolvedUrl.url;

    const resolvedHeaders = getProxyTargetHeaders(req);
    if (!resolvedHeaders.ok) {
        res.status(400).send({
            error: resolvedHeaders.error
        });
        return;
    }
    const header = resolvedHeaders.headers;
    if(!header['x-forwarded-for']){
        header['x-forwarded-for'] = req.ip
    }
    const timeoutMs = getRequestTimeoutMs(req.headers['risu-timeout-ms']);
    const timeout = createTimeoutController(timeoutMs);
    let originalResponse;
    try {
        // make request to original server
        originalResponse = await fetch(urlParam, {
            method: 'GET',
            headers: header,
            signal: timeout.signal
        });
        // get response body as stream
        const originalBody = originalResponse.body;
        // get response headers
        const head = new Headers(originalResponse.headers);
        head.delete('content-security-policy');
        head.delete('content-security-policy-report-only');
        head.delete('clear-site-data');
        head.delete('Cache-Control');
        head.delete('Content-Encoding');
        const headObj = {};
        for (let [k, v] of head) {
            headObj[k] = v;
        }
        // send response headers to client
        res.header(headObj);
        // send response status to client
        res.status(originalResponse.status);
        // fetch gives a null body for 204, 205 and 304; there is nothing to pipe
        if (!originalResponse.body) {
            res.end();
            return;
        }
        // send response body to client
        await pipeline(originalResponse.body, res);
    }
    catch (err) {
        if (err?.name === 'AbortError') {
            if (!res.headersSent) {
                res.status(504).send({
                    error: timeoutMs
                        ? `Proxy request timed out after ${timeoutMs}ms`
                        : 'Proxy request aborted'
                });
            } else {
                res.end();
            }
            return;
        }
        next(err);
        return;
    } finally {
        timeout.cleanup();
    }
}

let accessTokenCache = {
    token: null,
    expiry: 0
}
async function getSionywAccessToken() {
    if(accessTokenCache.token && Date.now() < accessTokenCache.expiry){
        return accessTokenCache.token;
    }
    //Schema of the client data file
    // {
    //     refresh_token: string;
    //     client_id: string;
    //     client_secret: string;
    // }
    
    const clientDataPath = path.join(process.cwd(), 'save', '__sionyw_client_data.json');
    let refreshToken = ''
    let clientId = ''
    let clientSecret = ''
    if(!existsSync(clientDataPath)){
        throw new Error('No Sionyw client data found');
    }
    const clientDataRaw = readFileSync(clientDataPath, 'utf-8');
    const clientData = JSON.parse(clientDataRaw);
    refreshToken = clientData.refresh_token;
    clientId = clientData.client_id;
    clientSecret = clientData.client_secret;

    //Oauth Refresh Token Flow
    
    const tokenResponse = await fetch('account.sionyw.com/account/api/oauth/token', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: clientId,
            client_secret: clientSecret
        })
    })

    if(!tokenResponse.ok){
        throw new Error('Failed to refresh Sionyw access token');
    }

    const tokenData = await tokenResponse.json();

    //Update the refresh token in the client data file
    if(tokenData.refresh_token && tokenData.refresh_token !== refreshToken){
        clientData.refresh_token = tokenData.refresh_token;
        writeFileSync(clientDataPath, JSON.stringify(clientData), 'utf-8');
    }

    accessTokenCache.token = tokenData.access_token;
    accessTokenCache.expiry = Date.now() + (tokenData.expires_in * 1000) - (5 * 60 * 1000); //5 minutes early

    return tokenData.access_token;
}


async function hubProxyFunc(req, res) {
    const excludedHeaders = [
        'content-encoding',
        'content-length',
        'transfer-encoding'
    ];

    try {
        const hubOrigin = new URL(hubURL).origin;
        const pathAndQuery = req.originalUrl.replace(/^\/hub-proxy/, '');
        const externalURL = new URL(hubURL + pathAndQuery);
        if (externalURL.origin !== hubOrigin) {
            res.status(400).send({ error: 'Invalid hub path' });
            return;
        }

        const headersToSend = { ...req.headers };
        delete headersToSend.host;
        delete headersToSend.connection;
        delete headersToSend['content-length'];
        delete headersToSend['x-risu-node-path'];
        delete headersToSend['risu-auth'];
        delete headersToSend.cookie;

        headersToSend.origin = hubOrigin;

        //if Authorization header is "Server-Auth, set the token to be Server-Auth
        if(headersToSend['Authorization'] === 'X-Node-Server-Auth'){
            //this requires password auth
            if(!await checkAuth(req, res)){
                return;
            }

            headersToSend['Authorization'] = "Bearer " + await getSionywAccessToken();
            delete headersToSend['risu-auth'];
        }
        
        
        const proxyBody = req.method !== 'GET' && req.method !== 'HEAD' && (Buffer.isBuffer(req.body) || typeof req.body === 'string')
            ? req.body
            : undefined;
        const response = await fetch(externalURL, {
            method: req.method,
            headers: headersToSend,
            body: proxyBody,
            redirect: 'manual',
            duplex: 'half'
        });
        
        for (const [key, value] of response.headers.entries()) {
            // Skip encoding-related headers to prevent double decoding
            if (excludedHeaders.includes(key.toLowerCase())) {
                continue;
            }
            res.setHeader(key, value);
        }
        res.status(response.status);

        if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
            const redirectUrl = new URL(response.headers.get('location'), externalURL);
            if (redirectUrl.origin !== hubOrigin) {
                res.removeHeader('location');
                res.status(502).send({ error: 'Hub redirected to a different origin' });
                return;
            }
            const newHeaders = { ...headersToSend };
            const redirectResponse = await fetch(redirectUrl, {
                method: req.method,
                headers: newHeaders,
                body: proxyBody,
                redirect: 'manual',
                duplex: 'half'
            });
            for (const [key, value] of redirectResponse.headers.entries()) {
                if (excludedHeaders.includes(key.toLowerCase())) {
                    continue;
                }
                res.setHeader(key, value);
            }
            res.status(redirectResponse.status);
            if (redirectResponse.body) {
                await pipeline(redirectResponse.body, res);
            } else {
                res.end();
            }
            return;
        }
        
        if (response.body) {
            await pipeline(response.body, res);
        } else {
            res.end();
        }
        
    } catch (error) {
        console.error("[Hub Proxy] Error:", error);
        if (!res.headersSent) {
            res.status(502).send({ error: 'Proxy request failed: ' + error.message });
        } else {
            res.end();
        }
    }
}

app.get('/proxy', requireAuth, proxyRouteLimiter, reverseProxyFunc_get);
app.get('/proxy2', requireAuth, proxyRouteLimiter, reverseProxyFunc_get);
app.get('/hub-proxy/*', hubProxyRouteLimiter, hubProxyFunc);

app.post('/proxy', requireAuth, proxyRouteLimiter, ...proxyBodyParsers, reverseProxyFunc);
app.post('/proxy2', requireAuth, proxyRouteLimiter, ...proxyBodyParsers, reverseProxyFunc);
app.post('/hub-proxy/*', hubProxyRouteLimiter, hubProxyPostLimiter, hubProxyBodyParser, (req, res) => {
    res.locals.pendingWork = hubProxyFunc(req, res);
    return res.locals.pendingWork;
});
app.post('/proxy-stream-jobs', requireAuth, proxyRouteLimiter, proxyStreamJobJsonParser, async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const encodedUrl = encodeURIComponent(rawUrl);
    const url = sanitizeTargetUrl(decodeURIComponent(encodedUrl));
    if (!url) {
        res.status(400).send({ error: 'Invalid target URL. Only local/private network http(s) endpoints are allowed.' });
        return;
    }

    const method = typeof req.body?.method === 'string' ? req.body.method.toUpperCase() : 'POST';
    if (!['POST', 'GET', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
        res.status(400).send({ error: 'Invalid method' });
        return;
    }

    const bodyBase64 = typeof req.body?.bodyBase64 === 'string' ? req.body.bodyBase64 : '';
    if (bodyBase64.length > PROXY_STREAM_MAX_BODY_BASE64_BYTES) {
        res.status(413).send({ error: 'Request body too large' });
        return;
    }
    if (proxyStreamJobs.size >= PROXY_STREAM_MAX_ACTIVE_JOBS) {
        res.status(429).send({ error: 'Too many active stream jobs. Retry shortly.' });
        return;
    }
    const headers = normalizeForwardHeaders(req.body?.headers);
    const heartbeatSec = normalizeHeartbeatSec(Number(req.body?.heartbeatSec));
    const job = createProxyStreamJob({
        heartbeatSec,
        timeoutMs: req.body?.timeoutMs
    });

    void runProxyStreamJob(job, {
        targetUrl: url,
        headers,
        method,
        bodyBase64,
        clientIp: req.ip
    });

    res.send({
        jobId: job.id,
        heartbeatSec: job.heartbeatSec
    });
});

app.delete('/proxy-stream-jobs/:jobId', requireAuth, proxyRouteLimiter, async (req, res) => {
    const job = proxyStreamJobs.get(req.params.jobId);
    if (!job) {
        res.send({ success: true });
        return;
    }
    job.abortController.abort();
    markJobDone(job);
    cleanupJob(job.id);
    res.send({ success: true });
});

// app.get('/api/password', async(req, res)=> {
//     if(password === ''){
//         res.send({status: 'unset'})
//     }
//     else if(req.body.password && req.body.password.trim() === password.trim()){
//         res.send({status:'correct'})
//     }
//     else{
//         res.send({status:'incorrect'})
//     }
// })

app.get('/api/test_auth', authRouteLimiter, async(req, res) => {

    if(!password){
        res.send({status: 'unset'})
    }
    else if(!await checkAuth(req, res, true)){
        res.send({status: 'incorrect'})
    }
    else{
        res.send({status: 'success'})
    }
})

app.post('/api/login', loginRouteLimiter, smallJsonParser, async (req, res) => {
    if(password === ''){
        res.status(400).send({error: 'Password not set'})
        return;
    }
    if(typeof req.body?.password !== 'string' || req.body.password.trim() === ''){
        res.status(400).send({error: 'Password incorrect'})
        return;
    }

    const { valid, needsMigration } = await verifyStoredPassword(req.body.password, password);
    if (!valid) {
        res.status(400).send({error: 'Password incorrect'})
        return;
    }

    if (!isValidEcP256Jwk(req.body?.publicKey)) {
        res.status(400).send({error: 'Invalid public key'})
        return;
    }

    let importedKey;
    try {
        importedKey = await importEcP256PublicKey(req.body.publicKey);
    } catch {
        res.status(400).send({error: 'Invalid public key'})
        return;
    }

    if (needsMigration) {
        await runPasswordSetupTask(async () => {
            if (password.startsWith(SCRYPT_PREFIX)) {
                return;
            }
            try {
                const migratedHash = await hashPasswordScrypt(req.body.password);
                await writeBufferAtomically(passwordPath, migratedHash, { encoding: 'utf-8', mode: 0o600 });
                password = migratedHash;
                console.log('[Server] Migrated legacy password hash to scrypt format.');
            } catch (error) {
                console.warn('[Server] Failed to migrate legacy password hash:', error?.message || error);
            }
        });
    }

    const pubKeyHash = await hashJSON(req.body.publicKey);
    try {
        await registerPublicKeyHash(pubKeyHash);
    } catch (error) {
        console.error('[Server] Failed to save device login:', error)
        res.status(500).send({error: 'Failed to save device login'})
        return
    }
    importedPublicKeyCache.set(pubKeyHash, importedKey);
    res.send({status:'success'})
})

app.post('/api/crypto', cryptoRouteLimiter, smallJsonParser, async (req, res) => {
    if (typeof req.body?.data !== 'string') {
        res.status(400).send({ error: 'Invalid crypto input' });
        return;
    }
    try {
        const hash = crypto.createHash('sha256')
        hash.update(Buffer.from(req.body.data, 'utf-8'))
        res.send(hash.digest('hex'))
    } catch (error) {
        res.status(500).send({ error: 'Crypto operation failed' });
    }
})


// One at a time, so that a second setup sees the password that the first one saved
app.post('/api/set_password', loginRouteLimiter, smallJsonParser, (req, res) => runPasswordSetupTask(() => setInitialPassword(req, res)))

async function setInitialPassword(req, res) {
    if(password !== ''){
        res.status(400).send("already set")
        return
    }
    if(!isValidSetupToken(req.body?.setupToken)){
        res.status(403).send({error: 'Invalid setup link. Open the setup link printed in the server log.'})
        return
    }
    const newPassword = req.body?.password
    if(typeof newPassword !== 'string' || newPassword.trim() === ''){
        res.status(400).send({error: 'Invalid password'})
        return
    }
    let hashedPassword;
    try {
        hashedPassword = await hashPasswordScrypt(newPassword);
        await writeBufferAtomically(passwordPath, hashedPassword, { encoding: 'utf-8', mode: 0o600 });
    } catch (error) {
        console.error('[Server] Failed to save password:', error)
        res.status(500).send({error: 'Failed to save password'})
        return
    }
    password = hashedPassword
    setupToken = ''
    res.send({status: 'success'})
}

app.get('/api/read', requireAuth, storageReadLimiter, async (req, res, next) => {
    const resolved = resolveStorageFilePath(req.headers['file-path']);
    if (!resolved.ok) {
        if (resolved.error === 'File path required') {
            console.log('no path');
        }
        res.status(400).send({
            error: resolved.error
        });
        return;
    }

    try {
        if(!existsSync(resolved.storageFilePath)){
            res.send();
        }
        else{
            res.setHeader('Content-Type','application/octet-stream');
            res.sendFile(resolved.storageFilePath, (error) => {
                if (!error) {
                    return;
                }
                if (error.code === 'ENOENT' && !res.headersSent) {
                    res.removeHeader('Content-Type');
                    res.send();
                    return;
                }
                if (!res.headersSent) {
                    next(error);
                }
            });
        }
    } catch (error) {
        next(error);
    }
});

app.get('/api/remove', requireAuth, storageWriteLimiter, async (req, res, next) => {
    const rawHeader = typeof req.headers['file-path'] === 'string' ? req.headers['file-path'] : '';
    const filePaths = rawHeader.split('$$');
    const resolvedPaths = [];

    for (const filePath of filePaths) {
        const resolved = resolveStorageFilePath(filePath);
        if (!resolved.ok) {
            res.status(400).send({
                error: resolved.error
            });
            return;
        }
        resolvedPaths.push(resolved.storageFilePath);
    }

    for (const targetPath of resolvedPaths) {
        try {
            await fs.rm(targetPath, { force: true });
        } catch (error) {
            next(error);
            return;
        }
    }
    res.send({
        success: true,
    });
});

app.get('/api/list', requireAuth, storageReadLimiter, async (req, res, next) => {
    try {
        const entries = await fs.readdir(savePath);
        const data = entries
            .filter((v) => v.length % 2 === 0 && isHex(v))
            .map((v) => Buffer.from(v, 'hex').toString('utf-8'));
        res.send({
            success: true,
            content: data
        });
    } catch (error) {
        next(error);
    }
});

function sendStorageWriteError(res, { normalizedFilePath, byteLength, error }) {
    const storageKey = Buffer.from(normalizedFilePath, 'hex').toString('utf-8');
    const errorCode = typeof error?.code === 'string' ? error.code : 'WRITE_FAILED';
    const errorMessage = error instanceof Error ? error.message : String(error);
    // The message can name the temp file, the final file or both, so hide the folder that they share
    const relativeSavePath = path.relative(process.cwd(), normalizedSavePath);
    const clientErrorMessage = errorMessage.split(normalizedSavePath).join(`.${path.sep}${relativeSavePath}`);
    const status = errorCode === 'ENOSPC' || errorCode === 'EDQUOT' ? 507 : 500;

    console.error('[Storage] Failed to write item:', {
        key: storageKey,
        size: byteLength,
        code: errorCode,
        message: errorMessage,
    });
    if (!res.headersSent) {
        if (!res.req.complete) {
            // A browser that is still uploading only reads this answer once the connection closes
            res.setHeader('Connection', 'close');
        }
        res.status(status).send({
            error: 'Failed to write storage item',
            code: errorCode,
            message: clientErrorMessage,
        });
    }
}

function validateWritePreconditions(req, res, next) {
    const resolved = resolveStorageFilePath(req.headers['file-path']);
    if (!resolved.ok) {
        markCloseIfIncomplete(req, res);
        res.status(400).send({
            error: resolved.error
        });
        return;
    }

    const contentLengthHeader = req.headers['content-length'];
    const declaredLength = typeof contentLengthHeader === 'string'
        ? Number.parseInt(contentLengthHeader, 10)
        : Number.NaN;
    if (Number.isFinite(declaredLength) && declaredLength > maxWriteBytes) {
        console.error('[Storage] Rejected oversized request:', {
            size: declaredLength,
            limit: maxWriteBytes,
        });
        markCloseIfIncomplete(req, res);
        res.status(413).send({
            error: 'Storage payload is too large',
            code: 'PAYLOAD_TOO_LARGE',
            message: `Storage writes are limited to ${maxWriteBytesLabel}.`,
        });
        return;
    }

    res.locals.writeTarget = resolved;
    next();
}

if (atomicWriteEnabled) {
    app.post('/api/write', requireAuth, storageWriteLimiter, validateWritePreconditions, async (req, res) => {
        const { normalizedFilePath, storageFilePath } = res.locals.writeTarget;
        const tempPath = path.join(normalizedSavePath, `${TEMP_FILE_PREFIX}${crypto.randomUUID()}`);
        let bytesWritten = 0;

        try {
            bytesWritten = await streamRequestToFile(req, tempPath, maxWriteBytes);
            await renameWithRetry(tempPath, storageFilePath);
            res.send({
                success: true
            });
        } catch (error) {
            await fs.rm(tempPath, { force: true }).catch(() => {});
            if (error?.code === 'PAYLOAD_TOO_LARGE') {
                console.error('[Storage] Rejected oversized request:', {
                    size: error.length,
                    limit: maxWriteBytes,
                });
                if (!res.headersSent) {
                    res.setHeader('Connection', 'close');
                    res.status(413).send({
                        error: 'Storage payload is too large',
                        code: 'PAYLOAD_TOO_LARGE',
                        message: `Storage writes are limited to ${maxWriteBytesLabel}.`,
                    });
                }
                return;
            }
            if (error?.code === 'UPLOAD_ABORTED') {
                if (!res.headersSent) {
                    res.status(400).send({
                        error: 'Storage upload aborted before completion',
                        code: 'UPLOAD_ABORTED',
                    });
                }
                return;
            }
            sendStorageWriteError(res, {
                normalizedFilePath,
                byteLength: bytesWritten,
                error,
            });
        }
    });
} else {
    app.post('/api/write', requireAuth, storageWriteLimiter, validateWritePreconditions, directWriteRawParser, async (req, res) => {
        const { normalizedFilePath, storageFilePath } = res.locals.writeTarget;
        const fileContent = req.body;
        if (!Buffer.isBuffer(fileContent)) {
            res.status(400).send({
                error: 'File content required'
            });
            return;
        }

        try {
            await fs.writeFile(storageFilePath, fileContent);
            res.send({
                success: true
            });
        } catch (error) {
            sendStorageWriteError(res, {
                normalizedFilePath,
                byteLength: fileContent.byteLength,
                error,
            });
        }
    });
}

const oauthData = {
    client_id: '',
    client_secret: '',
    config: {},
    code_verifier: ''

}
app.get('/api/oauth_login', async (req, res) => {
    const redirect_uri = (new URL (req.url)).host + '/api/oauth_callback'

    if(!redirect_uri){
        res.status(400).send({ error: 'redirect_uri is required' });
        return
    }
    if(!oauthData.client_id || !oauthData.client_secret){
        const discovery = await openid.discovery('https://account.sionyw.com/','','');
        oauthData.config = discovery;

        //oauth dynamic client registration
        //https://datatracker.ietf.org/doc/html/rfc7591

        const serverMeta = discovery.serverMetadata()
        //since we can't find a good library to do this, we will do it manually
        const registrationResponse = await fetch(serverMeta.registration_endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + (serverMeta.registration_access_token || '')
            },
            body: JSON.stringify({
                client_id: oauthData.client_id,
                client_secret: oauthData.client_secret,
                redirect_uris: [redirect_uri],
                response_types: ['code'],
                grant_types: ['authorization_code'],
                scope: 'risuai',
                token_endpoint_auth_method: 'client_secret_basic',
                client_name: 'Risuai Node Server',
            })
        });

        if(registrationResponse.status === 201 || registrationResponse.status === 200){
            const registrationData = await registrationResponse.json();
            oauthData.client_id = registrationData.client_id;
            oauthData.client_secret = registrationData.client_secret;
            discovery.clientMetadata().client_id = oauthData.client_id;
            discovery.clientMetadata().client_secret = oauthData.client_secret;
        }
        else{
            console.error('[Server] OAuth2 dynamic client registration failed:', registrationResponse.statusText);
            res.status(500).send({ error: 'OAuth2 client registration failed' });
            return
        }


        //now lets request

        let code_verifier = openid.randomPKCECodeVerifier();
        let code_challenge = await openid.calculatePKCECodeChallenge(code_verifier);

        oauthData.code_verifier = code_verifier;
        let redirectTo = openid.buildAuthorizationUrl(oauthData.config, {
            redirect_uri,
            code_challenge,
            code_challenge_method: 'S256',
            scope: 'risuai',
        })

        res.redirect(redirectTo.toString());

        return;

    }
    
    res.status(500).send({ error: 'OAuth2 login failed' });
});

app.get('/api/oauth_callback', async (req, res) => {

    //since this is a callback we don't need to check password

    const params = (new URL(req.url, `http://${req.headers.host}`)).searchParams;
    const code = params.get('code');

    if(!code){
        res.status(400).send({ error: 'code is required' });
        return
    }
    if(!oauthData.client_id || !oauthData.client_secret || !oauthData.code_verifier){
        res.status(400).send({ error: 'OAuth2 not initialized' });
        return
    }

    let tokens = await openid.authorizationCodeGrant(
        oauthData.config,   
        getCurrentUrl(),
        {
            pkceCodeVerifier: oauthData.code_verifier,
        },
    )

    writeFileSync(authCodePath, tokens.access_token, 'utf-8')

    res.send(tokens)
            
})

app.use((error, req, res, next) => {
    if (res.headersSent) {
        next(error);
        return;
    }
    markCloseIfIncomplete(req, res);
    res.type('json'); // sendFile may have set the type of the file already
    if (error?.type === 'entity.too.large') {
        if (req.path === '/api/write' && req.is('application/octet-stream')) {
            console.error('[Storage] Rejected oversized request:', {
                size: error.length,
                limit: error.limit,
            });
            res.status(413).send({
                error: 'Storage payload is too large',
                code: 'PAYLOAD_TOO_LARGE',
                message: `Storage writes are limited to ${maxWriteBytesLabel}.`,
            });
            return;
        }
        res.status(413).send({
            error: 'Request payload is too large',
            code: 'PAYLOAD_TOO_LARGE',
        });
        return;
    }
    if (error?.type === 'entity.parse.failed') {
        res.status(400).send({
            error: 'Invalid JSON payload',
            code: 'INVALID_JSON',
        });
        return;
    }
    console.error('[Server] Unhandled request error:', error);
    // The body parsers, sendFile and the router set a 4xx statusCode when the request itself was wrong
    const status = error?.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    res.status(status).send({
        error: http.STATUS_CODES[status],
    });
});

async function getHttpsOptions() {

    const keyPath = path.join(sslPath, 'server.key');
    const certPath = path.join(sslPath, 'server.crt');

    try {
 
        await fs.access(keyPath);
        await fs.access(certPath);

        const [key, cert] = await Promise.all([
            fs.readFile(keyPath),
            fs.readFile(certPath)
        ]);
       
        return { key, cert };

    } catch (error) {
        console.error('[Server] SSL setup errors:', error.message);
        console.log('[Server] Start the server with HTTP instead of HTTPS...');
        return null;
    }
}

function setupProxyStreamWebSocket(server) {
    const wsServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    server.on('upgrade', async (req, socket, head) => {
        // Without a listener, a connection reset during the login check below would stop the whole process
        socket.on('error', () => socket.destroy());
        try {
            const reqUrl = new URL(req.url, `http://${req.headers.host}`);
            if (!reqUrl.pathname.startsWith('/proxy-stream-jobs/') || !reqUrl.pathname.endsWith('/ws')) {
                socket.destroy();
                return;
            }

            const auth = reqUrl.searchParams.get('risu-auth') || req.headers['risu-auth'];
            if (!await isAuthorizedJwtHeader(auth)) {
                const clientIp = getClientIp(req);
                const retryAfterSec = isAuthIpBlocked(clientIp);
                if (retryAfterSec > 0) {
                    socket.write(`HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${retryAfterSec}\r\n\r\n`);
                    socket.destroy();
                    return;
                }
                recordAuthFailure(clientIp);
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
                return;
            }

            const pathParts = reqUrl.pathname.split('/').filter(Boolean);
            const jobId = pathParts.length >= 3 ? pathParts[1] : '';
            const job = proxyStreamJobs.get(jobId);
            if (!job) {
                socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
                socket.destroy();
                return;
            }

            wsServer.handleUpgrade(req, socket, head, (ws) => {
                wsServer.emit('connection', ws, req, jobId);
            });
        } catch {
            socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
            socket.destroy();
        }
    });

    wsServer.on('connection', (ws, _req, jobId) => {
        const job = proxyStreamJobs.get(jobId);
        if (!job) {
            ws.close();
            return;
        }

        job.clients.add(ws);
        ws.send(JSON.stringify({ type: 'job_accepted', jobId }));
        for (const event of job.pendingEvents) {
            ws.send(event);
        }
        job.pendingEvents = [];
        job.pendingBytes = 0;

        const pingTimer = setInterval(() => {
            if (ws.readyState !== ws.OPEN) {
                return;
            }
            ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }, job.heartbeatSec * 1000);

        ws.on('close', () => {
            clearInterval(pingTimer);
            const currentJob = proxyStreamJobs.get(jobId);
            if (!currentJob) {
                return;
            }
            currentJob.clients.delete(ws);
            if (currentJob.done && currentJob.clients.size === 0) {
                cleanupJob(jobId);
            }
        });

        ws.on('error', () => {
            clearInterval(pingTimer);
        });
    });
}

function configureServerTimeouts(server) {
    server.headersTimeout = 30 * 1000;
    server.keepAliveTimeout = 65 * 1000;
    server.requestTimeout = 0; // dropStalledBodies handles slow uploads
}

async function startServer() {
    try {
        await cleanupStaleTempFiles();
        const port = process.env.PORT || 6001;
        const host = process.env.RISU_HOST ? process.env.RISU_HOST.trim() : undefined;
        const httpsOptions = await getHttpsOptions();
        let server = null;

        const onListening = (protocol) => () => {
            const displayHost = host || 'localhost';
            console.log(`[Server] ${protocol.toUpperCase()} server is running.`);
            console.log(`[Server] ${protocol}://${displayHost}:${port}/`);
            const writeModeLabel = atomicWriteEnabled
                ? `atomic-stream (flush: ${writeFlushEnabled ? 'on' : 'off'})`
                : 'direct-buffer';
            console.log(`[Server] Storage write mode: ${writeModeLabel} (limit: ${maxWriteBytesLabel})`);
            logSetupLink(protocol, port);
        };

        if (httpsOptions) {
            // HTTPS
            server = https.createServer(httpsOptions, app);
            configureServerTimeouts(server);
            setupProxyStreamWebSocket(server);
            if (host) {
                server.listen(port, host, onListening('https'));
            } else {
                server.listen(port, onListening('https'));
            }
        } else {
            // HTTP
            server = http.createServer(app);
            configureServerTimeouts(server);
            setupProxyStreamWebSocket(server);
            if (host) {
                server.listen(port, host, onListening('http'));
            } else {
                server.listen(port, onListening('http'));
            }
        }
    } catch (error) {
        console.error('[Server] Failed to start server :', error);
        process.exit(1);
    }
}

(async () => {
    setInterval(() => {
        const now = Date.now();
        pruneAuthFailureStore();
        for (const [jobId, job] of proxyStreamJobs.entries()) {
            if (!job.done && now >= job.deadlineAt && !job.abortController.signal.aborted) {
                job.abortController.abort();
            }
            if (job.done && job.clients.size === 0 && job.cleanupAt > 0 && now >= job.cleanupAt) {
                cleanupJob(jobId);
                continue;
            }
            if (!job.done && now - job.updatedAt > Math.max(PROXY_STREAM_DEFAULT_TIMEOUT_MS, job.timeoutMs * 2)) {
                cleanupJob(jobId);
            }
        }
    }, PROXY_STREAM_GC_INTERVAL_MS);
    await startServer();
})();
