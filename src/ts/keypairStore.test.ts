// @vitest-environment happy-dom

import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./storage/database.svelte', () => ({ getDatabase: vi.fn() }))
vi.mock('./stores.svelte', () => ({ DBState: { db: undefined }, selectedCharID: { subscribe: vi.fn() } }))
vi.mock('./characters', () => ({ createBlankChar: vi.fn(), getCharImage: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))
vi.mock('@tauri-apps/plugin-fs', () => ({ readFile: vi.fn() }))
vi.mock('@tauri-apps/api/path', () => ({ basename: vi.fn() }))
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: vi.fn() }))
vi.mock('src/ts/platform', () => ({ isIOS: false, isTauri: false }))
vi.mock('src/lib/UI/PopupList.svelte', () => ({ default: {} }))

import { deleteKeypairStore, getKeypairStore, openKeypairStoreDB, saveKeypairStore } from './util'

async function makeKeyPair(){
    return await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair
}

/** True if the stored private key is the same key as the original (sign with it, verify with the original public key). */
async function sameKey(stored: CryptoKeyPair | null, original: CryptoKeyPair){
    if(!stored){
        return false
    }
    const data = new TextEncoder().encode('dpop')
    const algorithm = { name: 'ECDSA', hash: 'SHA-256' }
    const signature = await crypto.subtle.sign(algorithm, stored.privateKey, data)
    return await crypto.subtle.verify(algorithm, original.publicKey, signature, data)
}

function openRaw(version?: number, upgrade?: (db: IDBDatabase) => void): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = version === undefined ? indexedDB.open('DPoPDB') : indexedDB.open('DPoPDB', version)
        request.onupgradeneeded = () => upgrade?.(request.result)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
}

/** Creates the old (version 1) layout: only the store of whoever opened it first, plus one key. */
async function createVersion1(store: string, value: unknown){
    const db = await openRaw(1, (d) => d.createObjectStore(store))
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite')
        tx.objectStore(store).put(value, 'dpop')
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
    })
    db.close()
}

beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory())
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('DPoP keypair store', () => {
    it('saves and reads keys under both "" and "node"', async () => {
        const sionywKeys = await makeKeyPair()
        const nodeKeys = await makeKeyPair()

        await saveKeypairStore('', sionywKeys)
        await saveKeypairStore('node', nodeKeys)

        const a = await getKeypairStore('')
        const b = await getKeypairStore('node')
        expect(a?.privateKey).toBeTruthy()
        expect(b?.privateKey).toBeTruthy()
        // stays non-extractable
        expect(a?.privateKey.extractable).toBe(false)
        expect(b?.privateKey.extractable).toBe(false)
    })

    it('works in the other order too ("node" first)', async () => {
        await saveKeypairStore('node', await makeKeyPair())
        await saveKeypairStore('', await makeKeyPair())

        expect(await getKeypairStore('')).not.toBeNull()
        expect(await getKeypairStore('node')).not.toBeNull()
    })

    it('upgrades a version 1 DB with one store and keeps the old key', async () => {
        const oldKeys = await makeKeyPair()
        await createVersion1('DPoPStore', { privateKey: oldKeys.privateKey, publicKey: oldKeys.publicKey })

        const db = await openKeypairStoreDB('node')
        expect(db.version).toBe(2)
        expect([...db.objectStoreNames].sort()).toEqual(['DPoPStore', 'node'])
        db.close()

        const read = await getKeypairStore('')
        expect(await sameKey(read, oldKeys)).toBe(true)
        expect(await getKeypairStore('node')).toBeNull()
    })

    it('upgrades a version 1 DB created by node storage and keeps its key', async () => {
        const oldKeys = await makeKeyPair()
        await createVersion1('node', { privateKey: oldKeys.privateKey, publicKey: oldKeys.publicKey })

        await saveKeypairStore('', await makeKeyPair())

        expect(await sameKey(await getKeypairStore('node'), oldKeys)).toBe(true)
        expect(await getKeypairStore('')).not.toBeNull()
    })

    it('deleteKeypairStore("") removes only the sionyw key', async () => {
        await saveKeypairStore('', await makeKeyPair())
        await saveKeypairStore('node', await makeKeyPair())

        await deleteKeypairStore('')

        expect(await getKeypairStore('')).toBeNull()
        expect(await getKeypairStore('node')).not.toBeNull()
    })

    /** Wraps indexedDB.open so the test can watch close() on every connection util.ts opens. */
    function watchConnections(onOpen?: (db: IDBDatabase) => void){
        const realOpen = indexedDB.open.bind(indexedDB)
        const connections: { db: IDBDatabase, close: ReturnType<typeof vi.spyOn> }[] = []
        vi.spyOn(indexedDB, 'open').mockImplementation((name: string, version?: number) => {
            const request = realOpen(name, version)
            request.addEventListener('success', () => {
                const db = request.result
                connections.push({ db, close: vi.spyOn(db, 'close') })
                onOpen?.(db)
            })
            return request
        })
        return connections
    }

    it('closes the DB after a successful save and read', async () => {
        const connections = watchConnections()

        await saveKeypairStore('', await makeKeyPair())
        await getKeypairStore('')
        await deleteKeypairStore('')

        expect(connections).toHaveLength(3)
        for(const c of connections){
            expect(c.close).toHaveBeenCalled()
        }
    })

    it('closes the DB after a failed request (put throws)', async () => {
        const connections = watchConnections()

        // a value that can't be cloned makes put() throw
        await expect(saveKeypairStore('', { privateKey: (() => {}) as any, publicKey: {} as any })).rejects.toBeTruthy()

        expect(connections).toHaveLength(1)
        expect(connections[0].close).toHaveBeenCalled()
    })

    it('closes the DB after an aborted transaction', async () => {
        const connections = watchConnections((db) => {
            const realTransaction = db.transaction.bind(db)
            db.transaction = ((...args: Parameters<IDBDatabase['transaction']>) => {
                const tx = realTransaction(...args)
                queueMicrotask(() => tx.abort())
                return tx
            }) as IDBDatabase['transaction']
        })

        await expect(saveKeypairStore('', await makeKeyPair())).rejects.toBeTruthy()

        expect(connections).toHaveLength(1)
        expect(connections[0].close).toHaveBeenCalled()
    })

    it('a later version upgrade is not blocked after a failed transaction', async () => {
        await expect(saveKeypairStore('', { privateKey: (() => {}) as any, publicKey: {} as any })).rejects.toBeTruthy()

        const blocked = vi.fn()
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('DPoPDB', 3)
            request.onblocked = blocked
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
        expect(blocked).not.toHaveBeenCalled()
        expect(db.version).toBe(3)
        db.close()
    })
})
