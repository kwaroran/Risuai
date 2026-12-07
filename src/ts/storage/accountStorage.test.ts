// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    fetchProtectedResource: vi.fn(),
    isSionywActive: vi.fn(),
    loginToSionyw: vi.fn(),
    clearSionywCredentials: vi.fn(),
    alertLogin: vi.fn(),
    alertConfirm: vi.fn(),
    getDatabase: vi.fn(),
    forageKeys: vi.fn(),
    forageGetItem: vi.fn(),
    migrationSetItem: vi.fn(),
    reload: vi.fn(),
    events: [] as string[],
}))

vi.mock('../sionyw', () => ({
    fetchProtectedResource: mocks.fetchProtectedResource,
    isSionywActive: mocks.isSionywActive,
    loginToSionyw: mocks.loginToSionyw,
    clearSionywCredentials: mocks.clearSionywCredentials,
}))

vi.mock('../alert', () => ({
    alertLogin: mocks.alertLogin,
    alertConfirm: mocks.alertConfirm,
    alertNormalWait: vi.fn(),
    alertStore: { set: vi.fn() },
}))

vi.mock('./database.svelte', () => ({
    getDatabase: mocks.getDatabase,
}))

vi.mock('../globalApi.svelte', () => ({
    forageStorage: {
        keys: mocks.forageKeys,
        getItem: mocks.forageGetItem,
    },
    getUncleanables: vi.fn(),
    getUncleanablesSync: vi.fn(() => []),
}))

vi.mock('./risuSave', () => ({
    encodeRisuSave: vi.fn(async () => new Uint8Array([9])),
}))

vi.mock('./saveKV', () => ({ saveKV: {} }))
vi.mock('src/lang', () => ({ language: {} }))
vi.mock('../util', () => ({ sleep: vi.fn() }))

vi.mock('localforage', () => {
    const instance = () => ({
        setItem: mocks.migrationSetItem,
        getItem: vi.fn(async () => null),
    })
    return {
        default: {
            createInstance: vi.fn(instance),
            setItem: vi.fn(),
            getItem: vi.fn(async () => null),
        },
    }
})

type AccountStorageModule = typeof import('./accountStorage')
let mod: AccountStorageModule

/** What the client's own badLoginResponse() returns: text/plain, not JSON */
function clientBadLogin(){
    return new Response('Bad Login', {
        status: 403,
        headers: {
            'Content-Type': 'text/plain',
            'WWW-Authenticate': 'Bearer error="invalid_token"',
        },
    })
}

function json(body: unknown, status = 200){
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function calledUrls(){
    return mocks.fetchProtectedResource.mock.calls.map(([url]) => url as string)
}

beforeEach(async () => {
    vi.resetModules()
    localStorage.clear()
    mocks.events.length = 0
    for(const fn of Object.values(mocks)){
        if(typeof fn === 'function' && 'mockReset' in fn){
            (fn as ReturnType<typeof vi.fn>).mockReset()
        }
    }
    mocks.migrationSetItem.mockResolvedValue(undefined)
    mod = await import('./accountStorage')
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('AccountStorage with a sionyw login', () => {
    beforeEach(() => {
        mocks.isSionywActive.mockReturnValue(true)
        mocks.getDatabase.mockReturnValue({ account: { token: '', id: 'u', data: {}, sionyw: true } })
        mocks.alertConfirm.mockResolvedValue(true)
    })

    it('does not call the legacy login popup on a 403 during setItem', async () => {
        mocks.loginToSionyw.mockResolvedValue(false)
        mocks.fetchProtectedResource.mockImplementation(async (url: string) => {
            if(url === '/api/account/getsessionnumber'){
                return json({ sessionNumber: 1 })
            }
            return clientBadLogin()
        })
        const storage = new mod.AccountStorage()

        await expect(storage.setItem('k', new Uint8Array([1]))).rejects.toMatch(/sionyw login required/i)

        expect(mocks.alertLogin).not.toHaveBeenCalled()
        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
    })

    it('handles the client text/plain 403 from getsessionnumber without parsing it or writing', async () => {
        mocks.loginToSionyw.mockResolvedValue(false)
        mocks.fetchProtectedResource.mockResolvedValue(clientBadLogin())
        const storage = new mod.AccountStorage()

        const result = storage.setItem('k', new Uint8Array([1]))

        await expect(result).rejects.not.toBeInstanceOf(SyntaxError)
        await expect(result).rejects.toMatch(/sionyw login required/i)
        expect(calledUrls()).not.toContain('/api/account/write')
        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
    })

    it('setItem fails after one re-login attempt when the re-login resolves false', async () => {
        mocks.loginToSionyw.mockResolvedValue(false)
        mocks.fetchProtectedResource.mockResolvedValue(clientBadLogin())
        const storage = new mod.AccountStorage()

        await expect(storage.setItem('k', new Uint8Array([1]))).rejects.toBeTruthy()

        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
    })

    it('getItem fails after one re-login attempt when the re-login resolves false', async () => {
        mocks.loginToSionyw.mockResolvedValue(false)
        mocks.fetchProtectedResource.mockResolvedValue(clientBadLogin())
        const storage = new mod.AccountStorage()

        await expect(storage.getItem('database/database.bin')).rejects.toMatch(/sionyw login required/i)

        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
        expect(mocks.alertLogin).not.toHaveBeenCalled()
    })

    it('does not start a login when the user declines the re-login prompt', async () => {
        mocks.alertConfirm.mockResolvedValue(false)
        mocks.fetchProtectedResource.mockResolvedValue(clientBadLogin())
        const storage = new mod.AccountStorage()

        await expect(storage.getItem('database/database.bin')).rejects.toMatch(/sionyw login required/i)

        expect(mocks.loginToSionyw).not.toHaveBeenCalled()
    })

    it('stops after one successful re-login if the server still answers 403', async () => {
        mocks.loginToSionyw.mockResolvedValue(true)
        mocks.fetchProtectedResource.mockResolvedValue(clientBadLogin())
        const storage = new mod.AccountStorage()

        await expect(storage.getItem('database/database.bin')).rejects.toMatch(/sionyw login required/i)

        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
        expect(mocks.fetchProtectedResource).toHaveBeenCalledTimes(2)
    })

    it('retries the read after a successful re-login', async () => {
        mocks.loginToSionyw.mockResolvedValue(true)
        mocks.fetchProtectedResource
            .mockResolvedValueOnce(clientBadLogin())
            .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
        const storage = new mod.AccountStorage()

        const data = await storage.getItem('database/database.bin')

        expect([...data]).toEqual([1, 2, 3])
        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
    })

    it('shares one re-login prompt between parallel calls', async () => {
        let resolveLogin: (v: boolean) => void
        mocks.loginToSionyw.mockImplementation(() => new Promise((resolve) => { resolveLogin = resolve }))
        mocks.fetchProtectedResource.mockResolvedValue(clientBadLogin())
        const storage = new mod.AccountStorage()

        const a = storage.getItem('database/database.bin')
        const b = storage.getItem('other')
        await vi.waitFor(() => expect(mocks.loginToSionyw).toHaveBeenCalled())
        await new Promise((resolve) => setTimeout(resolve, 10))
        resolveLogin(false)

        await expect(a).rejects.toBeTruthy()
        await expect(b).rejects.toBeTruthy()
        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
        expect(mocks.alertConfirm).toHaveBeenCalledTimes(1)
    })
})

describe('AccountStorage with a legacy login', () => {
    beforeEach(() => {
        mocks.isSionywActive.mockReturnValue(false)
    })

    it('still uses the legacy login popup on a 403 during setItem', async () => {
        const db = { account: { token: 'legacy-token', id: 'u', data: {} } }
        mocks.getDatabase.mockReturnValue(db)
        mocks.alertLogin.mockResolvedValue(JSON.stringify({ token: 'legacy-token-2', id: 'u', data: {} }))
        let writes = 0
        mocks.fetchProtectedResource.mockImplementation(async (url: string) => {
            if(url === '/api/account/getsessionnumber'){
                return json({ sessionNumber: 1 })
            }
            writes++
            return writes === 1 ? new Response('denied', { status: 403 }) : new Response('k', { status: 200 })
        })
        const storage = new mod.AccountStorage()

        await expect(storage.setItem('k', new Uint8Array([1]))).resolves.toBe('k')

        expect(mocks.alertLogin).toHaveBeenCalledTimes(1)
        expect(mocks.loginToSionyw).not.toHaveBeenCalled()
        expect(localStorage.getItem('fallbackRisuToken')).toContain('legacy-token-2')
    })
})

describe('AccountStorage with a moved legacy account', () => {
    function movedResponse(){
        return new Response('moved', { status: 403, headers: { 'x-risu-status': 'moved' } })
    }

    beforeEach(() => {
        mocks.getDatabase.mockReturnValue({ account: { token: 'legacy-token', id: 'u', data: {} } })
        mocks.alertConfirm.mockResolvedValue(true)
    })

    it('starts the sionyw login instead of the legacy popup and retries with it', async () => {
        let active = false
        mocks.isSionywActive.mockImplementation(() => active)
        mocks.loginToSionyw.mockImplementation(async () => {
            active = true
            return true
        })
        mocks.fetchProtectedResource
            .mockResolvedValueOnce(movedResponse())
            .mockResolvedValueOnce(new Response(new Uint8Array([7]), { status: 200 }))
        const storage = new mod.AccountStorage()

        const data = await storage.getItem('database/database.bin')

        expect([...data]).toEqual([7])
        expect(mocks.alertLogin).not.toHaveBeenCalled()
        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
        expect(mocks.alertConfirm).toHaveBeenCalledWith(expect.stringMatching(/moved/i))
    })

    it('stops after one attempt when the sionyw login fails', async () => {
        mocks.isSionywActive.mockReturnValue(false)
        mocks.loginToSionyw.mockResolvedValue(false)
        mocks.fetchProtectedResource.mockImplementation(async (url: string) => {
            if(url === '/api/account/getsessionnumber'){
                return json({ sessionNumber: 1 })
            }
            return movedResponse()
        })
        const storage = new mod.AccountStorage()

        await expect(storage.setItem('k', new Uint8Array([1]))).rejects.toMatch(/sionyw login required/i)

        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
        expect(mocks.alertLogin).not.toHaveBeenCalled()
    })

    it('handles moved on getsessionnumber too', async () => {
        mocks.isSionywActive.mockReturnValue(false)
        mocks.loginToSionyw.mockResolvedValue(false)
        mocks.fetchProtectedResource.mockResolvedValue(movedResponse())
        const storage = new mod.AccountStorage()

        await expect(storage.setItem('k', new Uint8Array([1]))).rejects.toMatch(/sionyw login required/i)

        expect(calledUrls()).not.toContain('/api/account/write')
        expect(mocks.alertLogin).not.toHaveBeenCalled()
    })
})

describe('AccountStorage when the user picks the legacy login on the sionyw page', () => {
    const legacyAccount = { token: 'legacy-new', id: 'old-user', data: {}, vaild: true }

    beforeEach(() => {
        mocks.alertConfirm.mockResolvedValue(true)
        mocks.loginToSionyw.mockResolvedValue('legacy')
        mocks.alertLogin.mockResolvedValue(JSON.stringify(legacyAccount))
    })

    it('runs the legacy login, drops the sionyw login and retries with legacy', async () => {
        let active = true
        mocks.isSionywActive.mockImplementation(() => active)
        mocks.clearSionywCredentials.mockImplementation(async () => {
            active = false
        })
        const db: any = { account: { token: '', id: 'u', data: {}, sionyw: true } }
        mocks.getDatabase.mockReturnValue(db)
        mocks.fetchProtectedResource
            .mockResolvedValueOnce(clientBadLogin())
            .mockResolvedValueOnce(new Response(new Uint8Array([5]), { status: 200 }))
        const storage = new mod.AccountStorage()

        const data = await storage.getItem('database/database.bin')

        expect([...data]).toEqual([5])
        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
        expect(mocks.alertLogin).toHaveBeenCalledTimes(1)
        expect(mocks.clearSionywCredentials).toHaveBeenCalledTimes(1)
        expect(db.account).toMatchObject({ token: 'legacy-new', id: 'old-user', useSync: true })
        expect(storage.auth).toBe('legacy-new')
    })

    it('runs the legacy login for a moved legacy account without touching sionyw credentials', async () => {
        mocks.isSionywActive.mockReturnValue(false)
        mocks.getDatabase.mockReturnValue({ account: { token: 'legacy-token', id: 'u', data: {} } })
        mocks.fetchProtectedResource
            .mockResolvedValueOnce(new Response('moved', { status: 403, headers: { 'x-risu-status': 'moved' } }))
            .mockResolvedValueOnce(new Response(new Uint8Array([5]), { status: 200 }))
        const storage = new mod.AccountStorage()

        await storage.getItem('database/database.bin')

        expect(mocks.alertLogin).toHaveBeenCalledTimes(1)
        expect(mocks.clearSionywCredentials).not.toHaveBeenCalled()
        expect(localStorage.getItem('fallbackRisuToken')).toContain('legacy-new')
    })
})

describe('AccountStorage re-login sharing and session numbers', () => {
    const legacyAccount = { token: 'legacy-new', id: 'old-user', data: {} }

    function sessionHeaders(){
        return mocks.fetchProtectedResource.mock.calls
            .filter(([url]) => url === '/api/account/write')
            .map(([, init]) => init.headers['x-risu-session'])
    }

    it('runs the legacy hand-over once for parallel calls', async () => {
        let active = true
        mocks.isSionywActive.mockImplementation(() => active)
        mocks.clearSionywCredentials.mockImplementation(async () => { active = false })
        mocks.getDatabase.mockReturnValue({ account: { token: '', id: 'u', data: {}, sionyw: true } })
        mocks.alertConfirm.mockResolvedValue(true)
        mocks.loginToSionyw.mockResolvedValue('legacy')
        mocks.alertLogin.mockResolvedValue(JSON.stringify(legacyAccount))
        let calls = 0
        mocks.fetchProtectedResource.mockImplementation(async () => {
            calls++
            return calls <= 2 ? clientBadLogin() : new Response(new Uint8Array([1]), { status: 200 })
        })
        const storage = new mod.AccountStorage()

        await Promise.all([storage.getItem('database/database.bin'), storage.getItem('other')])

        expect(mocks.alertConfirm).toHaveBeenCalledTimes(1)
        expect(mocks.loginToSionyw).toHaveBeenCalledTimes(1)
        expect(mocks.alertLogin).toHaveBeenCalledTimes(1)
    })

    it('a 403 during the legacy login joins it instead of opening another prompt', async () => {
        mocks.isSionywActive.mockReturnValue(true)
        mocks.getDatabase.mockReturnValue({ account: { token: '', id: 'u', data: {}, sionyw: true } })
        mocks.alertConfirm.mockResolvedValue(true)
        mocks.loginToSionyw.mockResolvedValue('legacy')
        let finishLegacyLogin: (v: string) => void
        mocks.alertLogin.mockImplementation(() => new Promise((resolve) => { finishLegacyLogin = resolve }))
        mocks.fetchProtectedResource.mockResolvedValue(clientBadLogin())
        const storage = new mod.AccountStorage()

        const first = storage.getItem('database/database.bin').catch((e) => e)
        await vi.waitFor(() => expect(mocks.alertLogin).toHaveBeenCalled())
        const second = storage.getItem('other').catch((e) => e)
        await new Promise((resolve) => setTimeout(resolve, 10))

        expect(mocks.alertConfirm).toHaveBeenCalledTimes(1)
        finishLegacyLogin(JSON.stringify(legacyAccount))
        await first
        await second
        expect(mocks.alertLogin).toHaveBeenCalledTimes(1)
    })

    it('replaces a moved legacy account with the new legacy login', async () => {
        mocks.isSionywActive.mockReturnValue(false)
        const db: any = { account: { token: 'moved-token', id: 'u', data: {} } }
        mocks.getDatabase.mockReturnValue(db)
        mocks.alertConfirm.mockResolvedValue(true)
        mocks.loginToSionyw.mockResolvedValue('legacy')
        mocks.alertLogin.mockResolvedValue(JSON.stringify(legacyAccount))
        mocks.fetchProtectedResource
            .mockResolvedValueOnce(new Response('moved', { status: 403, headers: { 'x-risu-status': 'moved' } }))
            .mockResolvedValueOnce(new Response(new Uint8Array([1]), { status: 200 }))
        const storage = new mod.AccountStorage()

        await storage.getItem('database/database.bin')

        expect(db.account).toMatchObject({ token: 'legacy-new', id: 'old-user', useSync: true })
        expect(storage.auth).toBe('legacy-new')
    })

    it('gets a new session number after a sionyw re-login', async () => {
        mocks.isSionywActive.mockReturnValue(true)
        mocks.getDatabase.mockReturnValue({ account: { token: '', id: 'u', data: {}, sionyw: true } })
        mocks.alertConfirm.mockResolvedValue(true)
        mocks.loginToSionyw.mockResolvedValue(true)
        let session = 0
        let writes = 0
        mocks.fetchProtectedResource.mockImplementation(async (url: string) => {
            if(url === '/api/account/getsessionnumber'){
                return json({ sessionNumber: ++session * 10 })
            }
            writes++
            return writes === 1 ? clientBadLogin() : new Response('k', { status: 200 })
        })
        const storage = new mod.AccountStorage()

        await storage.setItem('k', new Uint8Array([1]))

        expect(sessionHeaders()).toEqual(['10', '20'])
    })

    it('keeps the session number after a plain legacy re-login (unchanged)', async () => {
        mocks.isSionywActive.mockReturnValue(false)
        mocks.getDatabase.mockReturnValue({ account: { token: 'legacy-token', id: 'u', data: {} } })
        mocks.alertLogin.mockResolvedValue(JSON.stringify({ token: 'legacy-token', id: 'u', data: {} }))
        let writes = 0
        mocks.fetchProtectedResource.mockImplementation(async (url: string) => {
            if(url === '/api/account/getsessionnumber'){
                return json({ sessionNumber: 10 })
            }
            writes++
            return writes === 1 ? new Response('denied', { status: 403 }) : new Response('k', { status: 200 })
        })
        const storage = new mod.AccountStorage()

        await storage.setItem('k', new Uint8Array([1]))

        expect(calledUrls().filter((u) => u === '/api/account/getsessionnumber')).toHaveLength(1)
        expect(sessionHeaders()).toEqual(['10', '10'])
    })
})

describe('AccountStorage.checkAuth', () => {
    function checkAuth(){
        const storage = new mod.AccountStorage()
        ;(storage as any).checkAuth()
        return storage
    }

    it('keeps a sionyw account when there is no fallbackRisuToken', () => {
        mocks.isSionywActive.mockReturnValue(true)
        const account = { token: '', id: 'u', data: {}, sionyw: true }
        const db = { account }
        mocks.getDatabase.mockReturnValue(db)

        checkAuth()

        expect(db.account).toBe(account)
    })

    it('keeps a sionyw account even with an old fallbackRisuToken', () => {
        mocks.isSionywActive.mockReturnValue(true)
        localStorage.setItem('fallbackRisuToken', JSON.stringify({ token: 'old-legacy', id: 'old' }))
        const account = { token: '', id: 'u', data: {}, sionyw: true }
        const db = { account }
        mocks.getDatabase.mockReturnValue(db)

        checkAuth()

        expect(db.account).toBe(account)
    })

    it('loads a legacy account from fallbackRisuToken as before', () => {
        mocks.isSionywActive.mockReturnValue(false)
        localStorage.setItem('fallbackRisuToken', JSON.stringify({ token: 'legacy', id: 'u', data: {} }))
        const db: any = {}
        mocks.getDatabase.mockReturnValue(db)

        const storage = checkAuth()

        expect(db.account).toEqual({ token: 'legacy', id: 'u', data: {}, useSync: true })
        expect(storage.auth).toBe('legacy')
    })

    it('never sets the account to null when there is no fallbackRisuToken', () => {
        mocks.isSionywActive.mockReturnValue(false)
        const db: any = {}
        mocks.getDatabase.mockReturnValue(db)

        checkAuth()

        expect(db.account).toBeUndefined()
    })
})

describe('unMigrationAccount', () => {
    it('keeps the sionyw credentials during the download loop and clears them before reload', async () => {
        mocks.isSionywActive.mockReturnValue(true)
        mocks.getDatabase.mockReturnValue({ account: { token: '', id: 'u', data: {}, sionyw: true } })
        mocks.forageKeys.mockResolvedValue(['a', 'b'])
        mocks.forageGetItem.mockImplementation(async (key: string) => {
            mocks.events.push(`download:${key}`)
            return new Uint8Array([1])
        })
        mocks.clearSionywCredentials.mockImplementation(async () => {
            mocks.events.push('clear')
        })
        mocks.reload.mockImplementation(() => {
            mocks.events.push('reload')
        })
        vi.stubGlobal('location', { reload: mocks.reload })

        await mod.unMigrationAccount()

        expect(mocks.events).toEqual(['download:a', 'download:b', 'clear', 'reload'])
    })

    it('does not touch sionyw credentials for a legacy account', async () => {
        mocks.isSionywActive.mockReturnValue(false)
        mocks.getDatabase.mockReturnValue({ account: { token: 'legacy', id: 'u', data: {} } })
        mocks.forageKeys.mockResolvedValue([])
        vi.stubGlobal('location', { reload: mocks.reload })

        await mod.unMigrationAccount()

        expect(mocks.clearSionywCredentials).not.toHaveBeenCalled()
        expect(mocks.reload).toHaveBeenCalledTimes(1)
    })
})
