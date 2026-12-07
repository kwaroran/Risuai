// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    fetchProtectedResource: vi.fn(),
    isSionywActive: vi.fn(),
    requestSionywRelogin: vi.fn(),
    getDatabase: vi.fn(),
    alertError: vi.fn(),
}))

vi.mock('../sionyw', () => ({
    fetchProtectedResource: mocks.fetchProtectedResource,
    isSionywActive: mocks.isSionywActive,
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

import { loadRisuAccountData } from './accounter'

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
