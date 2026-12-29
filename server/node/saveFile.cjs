const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

// Not a hex name, so no storage route can read, write or remove these files
const TEMP_FILE_PREFIX = '.__risu_tmp_';

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

// On Windows, a virus scanner or another program can hold the file for a moment
async function renameWithRetry(tempPath, targetPath) {
    const retryableCodes = ['EPERM', 'EBUSY', 'EACCES'];
    const maxAttempts = 5;
    for (let attempt = 1; ; attempt++) {
        try {
            await fs.rename(tempPath, targetPath);
            return;
        } catch (error) {
            if (!retryableCodes.includes(error?.code) || attempt === maxAttempts) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
        }
    }
}

// Replaces the file only once the new content is fully on disk, so a crash or a full disk keeps the old save
async function writeSaveFile(targetPath, data) {
    let mode;
    try {
        mode = (await fs.stat(targetPath)).mode & 0o777;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }

    const tempPath = path.join(path.dirname(targetPath), TEMP_FILE_PREFIX + crypto.randomUUID());
    const file = await fs.open(tempPath, 'wx', 0o600);
    try {
        try {
            await file.writeFile(data);
            if (mode !== undefined && process.platform !== 'win32') await file.chmod(mode);
            await file.sync();
        } finally {
            await file.close();
        }
        await renameWithRetry(tempPath, targetPath);
    } catch (error) {
        await fs.rm(tempPath, { force: true }).catch(() => {});
        throw error;
    }
}

// Another server sharing this directory may still be writing a recent file.
async function removeStaleTempFiles(savePath) {
    const cutoff = Date.now() - STALE_AFTER_MS;
    let names;
    try {
        names = await fs.readdir(savePath);
    } catch (error) {
        console.warn('[Storage] Failed to list temp files:', error);
        return;
    }
    for (const name of names) {
        if (!name.startsWith(TEMP_FILE_PREFIX)) continue;
        if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(name.slice(TEMP_FILE_PREFIX.length))) continue;
        const file = path.join(savePath, name);
        try {
            const stat = await fs.lstat(file);
            if (stat.isFile() && stat.mtimeMs < cutoff) await fs.unlink(file);
        } catch (error) {
            if (error.code !== 'ENOENT') console.warn('[Storage] Failed to remove stale temp file:', error);
        }
    }
}

module.exports = { TEMP_FILE_PREFIX, writeSaveFile, removeStaleTempFiles };
