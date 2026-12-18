import { BaseDirectory, readDir, remove } from "@tauri-apps/plugin-fs"
import { language } from "src/lang"
import { alertAssetList, alertConfirm, alertError, alertNormal, alertSelect, alertWait } from "../alert"
import { forageStorage, getBasename, getUncleanables } from "../globalApi.svelte"
import { isTauri } from "../platform"
import { getDatabase } from "./database.svelte"

async function listAssetKeys(): Promise<string[]> {
    if (isTauri) {
        const entries = await readDir('assets', { baseDir: BaseDirectory.AppData })
        return entries.filter((e) => e.name && !e.isDirectory).map((e) => 'assets/' + e.name)
    }
    return (await forageStorage.keys()).filter((k) => k.startsWith('assets/'))
}

/**
 * Lists stored asset files that nothing in the database references.
 * `failedCharacters` names cold-stored characters whose data could not be read:
 * their assets other than the main image are not counted as referenced.
 */
export async function findUnusedAssets() {
    const db = getDatabase()
    const failedCharacters: string[] = []
    const used = new Set(await getUncleanables(db, 'basename', {
        onColdStorageFailure: (cha) => failedCharacters.push(cha.name || cha.chaId),
    }))
    const unused = (await listAssetKeys()).filter((k) => !used.has(getBasename(k)))
    return { unused, failedCharacters }
}

async function removeAsset(key: string) {
    if (isTauri) {
        await remove(key, { baseDir: BaseDirectory.AppData })
    }
    else {
        await forageStorage.removeItem(key)
    }
}

export async function cleanUnusedAssets() {
    alertWait(language.cleanUnusedAssetsScanning)
    let result: Awaited<ReturnType<typeof findUnusedAssets>>
    try {
        result = await findUnusedAssets()
    } catch (error) {
        alertError(error)
        return
    }

    if (result.unused.length === 0) {
        alertNormal(language.cleanUnusedAssetsNone)
        return
    }
    if (result.failedCharacters.length > 0) {
        if (!await alertConfirm(language.cleanUnusedAssetsColdFailed(result.failedCharacters.join(', ')))) {
            return
        }
    }
    while (true) {
        const choice = await alertSelect([
            language.cleanUnusedAssetsDelete,
            language.cleanUnusedAssetsShowList,
            language.cancel,
        ], language.cleanUnusedAssetsConfirm(result.unused.length))
        if (choice === '0') {
            if (!await alertConfirm(language.cleanUnusedAssetsConfirm2(result.unused.length))) {
                return
            }
            break
        }
        if (choice !== '1') {
            return
        }
        await alertAssetList(result.unused)
    }

    let removed = 0
    let failed = 0
    for (let i = 0; i < result.unused.length; i++) {
        alertWait(`${language.cleanUnusedAssetsRemoving} (${i + 1} / ${result.unused.length})`)
        try {
            await removeAsset(result.unused[i])
            removed++
        } catch (error) {
            failed++
            console.error('Failed to remove asset', result.unused[i], error)
        }
    }
    alertNormal(language.cleanUnusedAssetsDone(removed, failed))
}
