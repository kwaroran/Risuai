export type PluginPermission = 'fetchLogs' | 'db' | 'dbWrite' | 'mainDom' | 'replacer' | 'provider' | 'sendChat' | 'inlay'

type PluginScriptHasher = (data: Uint8Array) => Promise<string>

export async function runWithPluginPermission<T>(
    requestPermission: () => Promise<boolean>,
    onAllowed: () => Promise<T>,
    deniedResult: T,
): Promise<T> {
    if (!(await requestPermission())) {
        return deniedResult
    }

    return onAllowed()
}

export function createPluginScriptHashGetter(script: string, hasher: PluginScriptHasher): () => Promise<string> {
    let scriptHash: Promise<string> | undefined

    return () => {
        scriptHash ??= hasher(new TextEncoder().encode(script))
        return scriptHash
    }
}

export function getPluginPermissionKey(scriptHash: string, permission: PluginPermission): string {
    return `${scriptHash}_${permission}`
}

export async function carryOverPermissionGrants(
    oldHash: string,
    newHash: string,
    storage: {
        keys(): Promise<string[]>
        getItem(key: string): Promise<unknown>
        setItem(key: string, value: boolean): Promise<unknown>
    },
    shouldSkip: (permission: PluginPermission) => Promise<boolean>,
): Promise<void> {
    if (oldHash === newHash) return

    const prefix = `${oldHash}_`
    for (const key of await storage.keys()) {
        if (!key.startsWith(prefix) || key.endsWith('_lastGrantTime')) continue
        const permission = key.slice(prefix.length) as PluginPermission
        if (await storage.getItem(key) !== true || await shouldSkip(permission)) continue
        await storage.setItem(getPluginPermissionKey(newHash, permission), true)
    }
}

export class PluginPermissionSessionCache {
    private decisions = new Map<string, boolean>()

    get(scriptHash: string, permission: PluginPermission): boolean | undefined {
        return this.decisions.get(getPluginPermissionKey(scriptHash, permission))
    }

    set(scriptHash: string, permission: PluginPermission, granted: boolean): void {
        this.decisions.set(getPluginPermissionKey(scriptHash, permission), granted)
    }
}
