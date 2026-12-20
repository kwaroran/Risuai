import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
    db: null as any,
    isTauri: false,
    storage: new Map<string, Uint8Array>(),
    files: new Set<string>(),
    failRemove: new Set<string>(),
    coldFailures: [] as string[],
    prompts: [] as string[],
    confirmAnswers: [] as boolean[],
    selectAnswers: [] as string[],
    shownLists: [] as string[][],
    normals: [] as string[],
}))

vi.mock(import('../alert'), () => ({
    alertConfirm: async (msg: string) => { state.prompts.push(msg); return state.confirmAnswers.shift() ?? true },
    alertSelect: async (_options: string[], display: string) => { state.prompts.push(display); return state.selectAnswers.shift() ?? '0' },
    alertAssetList: async (keys: string[]) => { state.shownLists.push(keys) },
    alertError: () => {},
    alertNormal: (msg: string) => { state.normals.push(msg) },
    alertWait: () => {},
}) as any)

vi.mock(import('../../lang'), () => ({
    language: {
        cleanUnusedAssetsScanning: 'scanning',
        cleanUnusedAssetsColdFailed: (names: string) => `cold failed: ${names}`,
        cleanUnusedAssetsNone: 'none',
        cleanUnusedAssetsConfirm: (count: number) => `confirm ${count}`,
        cleanUnusedAssetsDelete: 'delete',
        cleanUnusedAssetsConfirm2: (count: number) => `again ${count}`,
        cleanUnusedAssetsShowList: 'show list',
        cancel: 'cancel',
        cleanUnusedAssetsRemoving: 'removing',
        cleanUnusedAssetsDone: (count: number, failed: number) => `done ${count} failed ${failed}`,
    },
}) as any)

vi.mock(import('./database.svelte'), () => ({
    getDatabase: () => state.db,
}) as any)

vi.mock(import('../platform'), () => ({
    get isTauri() { return state.isTauri },
}) as any)

vi.mock(import('@tauri-apps/plugin-fs'), () => ({
    BaseDirectory: { AppData: 0 },
    readDir: async () => [
        ...[...state.files].map((name) => ({ name, isDirectory: false })),
        { name: 'subfolder', isDirectory: true },
    ],
    remove: async (path: string) => {
        if (state.failRemove.has(path)) throw new Error('locked')
        state.files.delete(path.slice('assets/'.length))
    },
}) as any)

vi.mock(import('../globalApi.svelte'), () => ({
    forageStorage: {
        keys: async () => [...state.storage.keys()],
        removeItem: async (key: string) => {
            if (state.failRemove.has(key)) throw new Error('locked')
            state.storage.delete(key)
        },
    },
    getBasename: (data: string) => data.split('/').pop(),
    getUncleanables: async (db: any, _uptype: string, options: any) => {
        for (const name of state.coldFailures) {
            options?.onColdStorageFailure?.({ name })
        }
        return db.used
    },
}) as any)

const { cleanUnusedAssets, findUnusedAssets } = await import('./unusedAssets')

function put(...keys: string[]) {
    for (const key of keys) {
        state.storage.set(key, new Uint8Array([1]))
    }
}

describe('unused asset cleanup', () => {
    beforeEach(() => {
        state.db = { used: ['used.png', 'bgm.mp3'] }
        state.isTauri = false
        state.storage.clear()
        state.files.clear()
        state.failRemove.clear()
        state.coldFailures = []
        state.prompts = []
        state.confirmAnswers = []
        state.selectAnswers = []
        state.shownLists = []
        state.normals = []
    })

    it('lists only asset keys nothing references', async () => {
        put('assets/used.png', 'assets/bgm.mp3', 'assets/orphan.webp', 'database/database.bin', 'coldstorage/x')
        const result = await findUnusedAssets()
        expect(result.unused).toEqual(['assets/orphan.webp'])
        expect(result.failedCharacters).toEqual([])
    })

    it('deletes unused assets after confirmation and keeps the rest', async () => {
        put('assets/used.png', 'assets/bgm.mp3', 'assets/orphan.webp', 'assets/orphan2.png', 'database/database.bin')
        await cleanUnusedAssets()
        expect([...state.storage.keys()].sort()).toEqual(['assets/bgm.mp3', 'assets/used.png', 'database/database.bin'])
        expect(state.prompts).toEqual(['confirm 2', 'again 2'])
        expect(state.normals).toEqual(['done 2 failed 0'])
    })

    it('deletes nothing when the user declines', async () => {
        put('assets/used.png', 'assets/orphan.webp')
        state.selectAnswers = ['2']
        await cleanUnusedAssets()
        expect(state.storage.has('assets/orphan.webp')).toBe(true)
    })

    it('deletes nothing when the user backs out at the second confirmation', async () => {
        put('assets/used.png', 'assets/orphan.webp')
        state.confirmAnswers = [false]
        await cleanUnusedAssets()
        expect(state.prompts).toEqual(['confirm 1', 'again 1'])
        expect(state.storage.has('assets/orphan.webp')).toBe(true)
    })

    it('shows the list without deleting, then asks again', async () => {
        put('assets/used.png', 'assets/orphan.webp')
        state.selectAnswers = ['1', '2']
        await cleanUnusedAssets()
        expect(state.shownLists).toEqual([['assets/orphan.webp']])
        expect(state.prompts).toEqual(['confirm 1', 'confirm 1'])
        expect(state.storage.has('assets/orphan.webp')).toBe(true)

        state.selectAnswers = ['1', '0']
        await cleanUnusedAssets()
        expect(state.storage.has('assets/orphan.webp')).toBe(false)
    })

    it('asks first when cold storage data could not be read, and stops on no', async () => {
        put('assets/used.png', 'assets/orphan.webp')
        state.coldFailures = ['Rika']
        state.confirmAnswers = [false]
        await cleanUnusedAssets()
        expect(state.prompts).toEqual(['cold failed: Rika'])
        expect(state.storage.has('assets/orphan.webp')).toBe(true)
    })

    it('continues after a cold storage warning when the user agrees', async () => {
        put('assets/used.png', 'assets/orphan.webp')
        state.coldFailures = ['Rika']
        await cleanUnusedAssets()
        expect(state.prompts).toEqual(['cold failed: Rika', 'confirm 1', 'again 1'])
        expect(state.storage.has('assets/orphan.webp')).toBe(false)
    })

    it('reports when there is nothing to clean, without the cold storage warning', async () => {
        put('assets/used.png')
        state.coldFailures = ['Rika']
        await cleanUnusedAssets()
        expect(state.prompts).toEqual([])
        expect(state.normals).toEqual(['none'])
    })

    it('counts files it could not remove', async () => {
        put('assets/used.png', 'assets/orphan.webp', 'assets/locked.png')
        state.failRemove.add('assets/locked.png')
        await cleanUnusedAssets()
        expect(state.normals).toEqual(['done 1 failed 1'])
        expect(state.storage.has('assets/locked.png')).toBe(true)
    })

    it('uses the assets folder on Tauri and skips directories', async () => {
        state.isTauri = true
        state.files = new Set(['used.png', 'orphan.webp'])
        expect((await findUnusedAssets()).unused).toEqual(['assets/orphan.webp'])
        await cleanUnusedAssets()
        expect([...state.files]).toEqual(['used.png'])
    })
})
