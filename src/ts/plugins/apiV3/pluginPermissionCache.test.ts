import { describe, expect, it, vi } from 'vitest'
import {
    carryOverPermissionGrants,
    createPluginScriptHashGetter,
    getPluginPermissionKey,
    PluginPermissionSessionCache,
    runWithPluginPermission,
} from './pluginPermissionCache'

describe('runWithPluginPermission', () => {
    it('does not invoke the protected callback when permission is denied', async () => {
        const onAllowed = vi.fn(async () => 'allowed')

        const result = await runWithPluginPermission(
            async () => false,
            onAllowed,
            'denied',
        )

        expect(result).toBe('denied')
        expect(onAllowed).not.toHaveBeenCalled()
    })

    it('invokes the protected callback when permission is granted', async () => {
        const onAllowed = vi.fn(async () => 'allowed')

        const result = await runWithPluginPermission(
            async () => true,
            onAllowed,
            'denied',
        )

        expect(result).toBe('allowed')
        expect(onAllowed).toHaveBeenCalledOnce()
    })
})

describe('createPluginScriptHashGetter', () => {
    it('hashes the loaded plugin script only once', async () => {
        let hashCalls = 0
        const getScriptHash = createPluginScriptHashGetter('plugin-script', async (data) => {
            hashCalls++
            expect(new TextDecoder().decode(data)).toBe('plugin-script')
            return 'script-hash'
        })

        expect(hashCalls).toBe(0)

        const hashes = await Promise.all([
            getScriptHash(),
            getScriptHash(),
            getScriptHash(),
        ])

        expect(hashes).toEqual(['script-hash', 'script-hash', 'script-hash'])
        expect(hashCalls).toBe(1)
    })
})

describe('carryOverPermissionGrants', () => {
    function createStorage(items: Record<string, unknown>) {
        return {
            keys: vi.fn(async () => Object.keys(items)),
            getItem: vi.fn(async (key: string) => items[key]),
            setItem: vi.fn(async (key: string, value: boolean) => {
                items[key] = value
            }),
        }
    }

    it('copies grants including permissions outside the current list', async () => {
        const storage = createStorage({ old_db: true, 'old_mcp:foo': true })

        await carryOverPermissionGrants('old', 'new', storage, async () => false)

        expect(storage.setItem.mock.calls).toEqual([['new_db', true], ['new_mcp:foo', true]])
    })

    it('ignores other hashes and reconfirmation timestamps', async () => {
        const storage = createStorage({
            older_db: true,
            plugin_db_lastGrantTime: 123,
            old_db_lastGrantTime: 456,
        })

        await carryOverPermissionGrants('old', 'new', storage, async () => false)

        expect(storage.getItem).not.toHaveBeenCalled()
        expect(storage.setItem).not.toHaveBeenCalled()
    })

    it('ignores stored values other than true', async () => {
        const storage = createStorage({ old_db: 1, old_provider: false })

        await carryOverPermissionGrants('old', 'new', storage, async () => false)

        expect(storage.setItem).not.toHaveBeenCalled()
    })

    it('skips only permissions for which the async predicate returns true', async () => {
        const storage = createStorage({ old_db: true, old_inlay: true })

        await carryOverPermissionGrants('old', 'new', storage, async permission => permission === 'db')

        expect(storage.setItem.mock.calls).toEqual([['new_inlay', true]])
    })

    it('does not access storage for identical hashes', async () => {
        const storage = createStorage({ old_db: true })

        await carryOverPermissionGrants('old', 'old', storage, async () => false)

        expect(storage.keys).not.toHaveBeenCalled()
        expect(storage.getItem).not.toHaveBeenCalled()
        expect(storage.setItem).not.toHaveBeenCalled()
    })
})

describe('PluginPermissionSessionCache', () => {
    it('keeps permission decisions isolated by permission', () => {
        const cache = new PluginPermissionSessionCache()

        cache.set('script-hash', 'fetchLogs', true)

        expect(cache.get('script-hash', 'fetchLogs')).toBe(true)
        expect(cache.get('script-hash', 'db')).toBeUndefined()
    })

    it('keeps denied permissions from blocking other permissions', () => {
        const cache = new PluginPermissionSessionCache()

        cache.set('script-hash', 'mainDom', false)

        expect(cache.get('script-hash', 'mainDom')).toBe(false)
        expect(cache.get('script-hash', 'sendChat')).toBeUndefined()
    })

    it('invalidates session decisions when the plugin script changes', () => {
        const cache = new PluginPermissionSessionCache()

        cache.set('old-script-hash', 'db', true)

        expect(cache.get('old-script-hash', 'db')).toBe(true)
        expect(cache.get('new-script-hash', 'db')).toBeUndefined()
    })

    it('preserves the existing persistent permission key format', () => {
        expect(getPluginPermissionKey('script-hash', 'provider')).toBe('script-hash_provider')
    })
})
