// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    fetchProtectedResource: vi.fn(),
    isSionywActive: vi.fn(),
    needsSionywLoginOnThisDevice: vi.fn(),
    fetchSionywUsername: vi.fn(),
    requestSionywRelogin: vi.fn(),
    getDatabase: vi.fn(),
    alertError: vi.fn(),
}))

vi.mock('../sionyw', () => ({
    fetchProtectedResource: mocks.fetchProtectedResource,
    isSionywActive: mocks.isSionywActive,
    needsSionywLoginOnThisDevice: mocks.needsSionywLoginOnThisDevice,
    fetchSionywUsername: mocks.fetchSionywUsername,
}))
vi.mock('../storage/accountStorage', () => ({ requestSionywRelogin: mocks.requestSionywRelogin }))
vi.mock('../storage/database.svelte', () => ({ getDatabase: mocks.getDatabase, setDatabase: vi.fn() }))
vi.mock('../alert', () => ({
    alertConfirm: vi.fn(),
    alertError: mocks.alertError,
    alertMd: vi.fn(),
    alertNormal: vi.fn(),
    alertSelect: vi.fn(),
    alertWait: vi.fn(),
}))
vi.mock('../characterCards', () => ({ hubURL: 'https://hub.test' }))
vi.mock('../globalApi.svelte', () => ({ AppendableBuffer: class {} }))
vi.mock('../storage/risuSave', () => ({ decodeRisuSave: vi.fn() }))
vi.mock('../storage/saveKV', () => ({ saveKV: {} }))
vi.mock('src/lang', () => ({ language: {} }))

import { isOwnRealmCard, loadRisuAccountData, removeRealmCard, saveRisuAccountData } from './accounter'

function moved(){
    return new Response('moved', { status: 403, headers: { 'x-risu-status': 'moved' } })
}

function json(body: unknown){
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

let db: any

beforeEach(() => {
    for(const fn of Object.values(mocks)){
        fn.mockReset()
    }
    db = { account: { token: 'moved-token', id: 'u', data: {} } }
    mocks.getDatabase.mockImplementation(() => db)
    mocks.isSionywActive.mockReturnValue(false)
    mocks.needsSionywLoginOnThisDevice.mockReturnValue(false)
    vi.unstubAllGlobals()
})

describe('loadRisuAccountData with a moved legacy account', () => {
    it('offers the sionyw login and loads again after it', async () => {
        let active = false
        mocks.isSionywActive.mockImplementation(() => active)
        mocks.requestSionywRelogin.mockImplementation(async () => {
            active = true
            db.account.sionyw = true
            return { result: true }
        })
        mocks.fetchProtectedResource
            .mockResolvedValueOnce(moved())
            .mockResolvedValueOnce(json({ vaild: true, id: 'sionyw-id' }))

        await loadRisuAccountData()

        expect(mocks.requestSionywRelogin).toHaveBeenCalledWith(expect.stringMatching(/moved/i))
        expect(mocks.fetchProtectedResource).toHaveBeenCalledTimes(2)
        expect(db.account.id).toBe('sionyw-id')
        expect(mocks.alertError).not.toHaveBeenCalled()
    })

    it('uses the legacy login the user picked instead', async () => {
        mocks.requestSionywRelogin.mockImplementation(async () => {
            db.account = undefined
            return { result: 'legacy', legacyAccount: JSON.stringify({ id: 'other', token: 'legacy-new', data: { vaild: true } }) }
        })
        mocks.fetchProtectedResource
            .mockResolvedValueOnce(moved())
            .mockResolvedValueOnce(json({ vaild: true, access_token: 'drive' }))

        await loadRisuAccountData()

        expect(db.account).toEqual({ id: 'other', token: 'legacy-new', data: { vaild: true, access_token: 'drive' } })
        // a non-sync login is not written to fallbackRisuToken
        expect(localStorage.getItem('fallbackRisuToken')).toBeNull()
    })

    it('stops quietly when the user declines', async () => {
        mocks.requestSionywRelogin.mockResolvedValue({ result: false })
        mocks.fetchProtectedResource.mockResolvedValue(moved())

        await loadRisuAccountData()

        expect(mocks.fetchProtectedResource).toHaveBeenCalledTimes(1)
        expect(mocks.alertError).not.toHaveBeenCalled()
    })

    it('tries the login only once', async () => {
        mocks.requestSionywRelogin.mockResolvedValue({ result: true })
        mocks.fetchProtectedResource.mockResolvedValue(moved())

        await loadRisuAccountData()

        expect(mocks.requestSionywRelogin).toHaveBeenCalledTimes(1)
        expect(mocks.fetchProtectedResource).toHaveBeenCalledTimes(2)
        expect(mocks.alertError).toHaveBeenCalledTimes(1)
    })

    it('shows the server text for a 403 without moved (unchanged)', async () => {
        mocks.fetchProtectedResource.mockResolvedValue(new Response('Bad Login', { status: 403 }))

        await loadRisuAccountData()

        expect(mocks.requestSionywRelogin).not.toHaveBeenCalled()
        expect(mocks.alertError).toHaveBeenCalledWith('Bad Login')
    })
})

describe('sionyw account data', () => {
    beforeEach(() => {
        mocks.isSionywActive.mockReturnValue(true)
        db = { account: { token: '', id: '', data: {}, sionyw: true } }
    })

    it('loads the storage id and the Drive data', async () => {
        mocks.fetchProtectedResource.mockResolvedValue(json({ vaild: true, id: 'hash-id', access_token: 'drive' }))

        await loadRisuAccountData()

        expect(db.account.id).toBe('hash-id')
        expect(db.account.data).toEqual({ vaild: true, id: 'hash-id', access_token: 'drive' })
        expect(db.account.name).toBeUndefined()
    })

    it('stores the sionyw username for display, keeping the storage id', async () => {
        mocks.fetchProtectedResource.mockResolvedValue(json({ vaild: true, id: 'hash-id' }))
        mocks.fetchSionywUsername.mockResolvedValue('alice')

        await loadRisuAccountData()

        expect(db.account.name).toBe('alice')
        expect(db.account.id).toBe('hash-id')
    })

    it('saves through fetchProtectedResource without a token in the body', async () => {
        db.account.data = { refresh_token: 'r' }
        const fetchSpy = vi.fn()
        vi.stubGlobal('fetch', fetchSpy)
        mocks.fetchProtectedResource.mockResolvedValue(new Response('ok', { status: 200 }))

        await saveRisuAccountData()

        expect(fetchSpy).not.toHaveBeenCalled()
        expect(mocks.fetchProtectedResource).toHaveBeenCalledTimes(1)
        const [path, init] = mocks.fetchProtectedResource.mock.calls[0]
        expect(path).toBe('/hub/account/save')
        expect(JSON.parse(init.body)).toEqual({ save: { refresh_token: 'r' } })
        expect(mocks.alertError).not.toHaveBeenCalled()
    })

    it('shows the server text when the save fails', async () => {
        mocks.fetchProtectedResource.mockResolvedValue(new Response('nope', { status: 403 }))

        await saveRisuAccountData()

        expect(mocks.alertError).toHaveBeenCalledWith('nope')
    })
})

describe('legacy save (unchanged)', () => {
    it('posts the token in the body', async () => {
        const fetchSpy = vi.fn(async () => new Response('ok', { status: 200 }))
        vi.stubGlobal('fetch', fetchSpy)

        await saveRisuAccountData()

        expect(mocks.fetchProtectedResource).not.toHaveBeenCalled()
        const [url, init] = fetchSpy.mock.calls[0] as any
        expect(url).toBe('https://hub.test/hub/account/save')
        expect(JSON.parse(init.body)).toEqual({ token: 'moved-token', save: {} })
    })
})

describe('a sionyw database on a device without the sionyw login', () => {
    beforeEach(() => {
        db = { account: { token: '', id: 'hash-id', data: {}, sionyw: true } }
        mocks.needsSionywLoginOnThisDevice.mockReturnValue(true)
    })

    it('offers the login instead of calling the server', async () => {
        mocks.requestSionywRelogin.mockResolvedValue({ result: false })

        await loadRisuAccountData()

        expect(mocks.requestSionywRelogin).toHaveBeenCalledWith(expect.stringMatching(/this device/i))
        expect(mocks.fetchProtectedResource).not.toHaveBeenCalled()
        expect(mocks.alertError).not.toHaveBeenCalled()
    })

    it('loads after the login', async () => {
        mocks.requestSionywRelogin.mockImplementation(async () => {
            mocks.needsSionywLoginOnThisDevice.mockReturnValue(false)
            mocks.isSionywActive.mockReturnValue(true)
            return { result: true }
        })
        mocks.fetchProtectedResource.mockResolvedValue(json({ vaild: true, id: 'hash-id' }))

        await loadRisuAccountData()

        expect(mocks.fetchProtectedResource).toHaveBeenCalledTimes(1)
        expect(db.account.data).toEqual({ vaild: true, id: 'hash-id' })
    })
})

describe('realm card ownership and removal', () => {
    it('does not ask for a username on a legacy load', async () => {
        mocks.fetchProtectedResource.mockResolvedValue(json({ vaild: true }))

        await loadRisuAccountData()

        expect(mocks.fetchSionywUsername).not.toHaveBeenCalled()
    })

    it('compares the legacy token hash (unchanged)', () => {
        db = { account: { token: 'a-creator-b', id: 'x', data: {} } }
        expect(isOwnRealmCard('creator')).toBe(true)
        expect(isOwnRealmCard('someone')).toBe(false)
        expect(isOwnRealmCard('')).toBe(false)
    })

    it('compares the storage id for sionyw', () => {
        mocks.isSionywActive.mockReturnValue(true)
        db = { account: { token: '', id: 'hash-id', data: {}, sionyw: true } }
        expect(isOwnRealmCard('hash-id')).toBe(true)
        expect(isOwnRealmCard('other')).toBe(false)
        db.account.id = ''
        expect(isOwnRealmCard('')).toBe(false)
    })

    it('is false without an account', () => {
        db = {}
        expect(isOwnRealmCard('creator')).toBe(false)
    })

    it('removes through fetchProtectedResource for sionyw, without a token', async () => {
        mocks.isSionywActive.mockReturnValue(true)
        const fetchSpy = vi.fn()
        vi.stubGlobal('fetch', fetchSpy)
        mocks.fetchProtectedResource.mockResolvedValue(new Response('removed'))

        await removeRealmCard('card-1')

        expect(fetchSpy).not.toHaveBeenCalled()
        const [path, init] = mocks.fetchProtectedResource.mock.calls[0]
        expect(path).toBe('/hub/remove')
        expect(init.method).toBe('POST')
        expect(JSON.parse(init.body)).toEqual({ id: 'card-1' })
    })

    it('removes with the token in the body for legacy (unchanged)', async () => {
        const fetchSpy = vi.fn(async () => new Response('removed'))
        vi.stubGlobal('fetch', fetchSpy)

        await removeRealmCard('card-1')

        const [url, init] = fetchSpy.mock.calls[0] as any
        expect(url).toBe('https://hub.test/hub/remove')
        expect(JSON.parse(init.body)).toEqual({ id: 'card-1', token: 'moved-token' })
    })
})
