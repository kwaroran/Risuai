// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SIONYW_ORIGIN = 'https://account.sionyw.com'
const HUB = 'https://hub.test'

const mocks = vi.hoisted(() => ({
    discovery: vi.fn(),
    refreshTokenGrant: vi.fn(),
    authorizationCodeGrant: vi.fn(),
    getDPoPHandle: vi.fn(),
    buildAuthorizationUrl: vi.fn(),
    randomState: vi.fn(),
    fetchNative: vi.fn(),
    openURL: vi.fn(),
    onOpenUrl: vi.fn(),
    isTauri: false,
    tauriWriteFile: vi.fn(),
    tauriReadFile: vi.fn(),
    getKeypairStore: vi.fn(),
    saveKeypairStore: vi.fn(),
    deleteKeypairStore: vi.fn(),
    alertError: vi.fn(),
    alertSelect: vi.fn(),
    DBState: { db: undefined as any },
    alertStore: null as any,
}))

vi.mock('openid-client', () => ({
    discovery: mocks.discovery,
    refreshTokenGrant: mocks.refreshTokenGrant,
    authorizationCodeGrant: mocks.authorizationCodeGrant,
    getDPoPHandle: mocks.getDPoPHandle,
    buildAuthorizationUrl: mocks.buildAuthorizationUrl,
    randomState: mocks.randomState,
    randomPKCECodeVerifier: () => 'verifier',
    calculatePKCECodeChallenge: async () => 'challenge',
    Configuration: class {
        constructor(public metadata: any, public clientId: string, public clientSecret: string){}
        serverMetadata(){
            return this.metadata
        }
    },
}))

vi.mock('./characterCards', () => ({ hubURL: 'https://hub.test' }))
vi.mock('./globalApi.svelte', () => ({ fetchNative: mocks.fetchNative, openURL: mocks.openURL }))
vi.mock('@tauri-apps/plugin-deep-link', () => ({ onOpenUrl: mocks.onOpenUrl }))
vi.mock('./stores.svelte', async () => {
    const { writable } = await import('svelte/store')
    mocks.alertStore = writable({ type: 'none', msg: '' })
    return { DBState: mocks.DBState, alertStore: mocks.alertStore }
})
vi.mock('@tauri-apps/plugin-fs', () => ({
    readFile: mocks.tauriReadFile,
    writeFile: mocks.tauriWriteFile,
    remove: vi.fn(),
    BaseDirectory: { AppData: 1 },
}))
vi.mock('src/ts/platform', () => ({
    get isTauri(){
        return mocks.isTauri
    },
}))
vi.mock('./util', () => ({
    getKeypairStore: mocks.getKeypairStore,
    saveKeypairStore: mocks.saveKeypairStore,
    deleteKeypairStore: mocks.deleteKeypairStore,
}))
vi.mock('./alert', () => ({ alertError: mocks.alertError, alertSelect: mocks.alertSelect }))

type SionywModule = typeof import('./sionyw')
let sionyw: SionywModule
const fetchMock = vi.fn()

const metadata = {
    issuer: 'https://account.sionyw.com/',
    registration_endpoint: 'https://account.sionyw.com/account/api/oauth/register',
}

function storeOauthData(refreshToken = 'refresh-1'){
    localStorage.setItem('oauthData.json', Buffer.from(JSON.stringify({
        refresh_token: refreshToken,
        client_id: 'client-1',
        client_secret: 'secret-1',
    })).toString('base64'))
}

function readStoredOauthData(){
    return JSON.parse(Buffer.from(localStorage.getItem('oauthData.json'), 'base64').toString())
}

function loginAsSionyw(){
    storeOauthData()
    localStorage.setItem('sionywActive', 'true')
}

function invalidTokenResponse(){
    return new Response('{"error":"invalid_token"}', {
        status: 403,
        headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
    })
}

function revokedError(){
    // shape of openid-client v6 ResponseBodyError: generic message, OAuth error code in .error
    return Object.assign(new Error('server responded with an error in the response body'), {
        name: 'ResponseBodyError',
        error: 'invalid_grant',
        status: 400,
    })
}

function authHeader(callIndex: number){
    return new Headers(fetchMock.mock.calls[callIndex][1].headers).get('Authorization')
}

let tokenCounter = 0

beforeEach(async () => {
    vi.resetModules()
    localStorage.clear()
    tokenCounter = 0
    mocks.DBState.db = { account: undefined }
    for(const fn of [
        mocks.discovery, mocks.refreshTokenGrant, mocks.authorizationCodeGrant, mocks.getDPoPHandle,
        mocks.buildAuthorizationUrl, mocks.randomState, mocks.fetchNative, mocks.getKeypairStore,
        mocks.saveKeypairStore, mocks.deleteKeypairStore, mocks.alertError, fetchMock,
    ]){
        fn.mockReset()
    }
    mocks.discovery.mockImplementation(async () => ({ serverMetadata: () => metadata }))
    mocks.getDPoPHandle.mockReturnValue({ dpop: true })
    mocks.getKeypairStore.mockResolvedValue({ privateKey: {}, publicKey: {} })
    mocks.refreshTokenGrant.mockImplementation(async () => ({
        access_token: `access-${++tokenCounter}`,
        expires_in: 3600,
    }))
    fetchMock.mockImplementation(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    sionyw = await import('./sionyw')
})

afterEach(async () => {
    // cancel a login that a test left pending, so it can't touch the next test's spies
    await sionyw?.clearSionywCredentials()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

describe('fetchProtectedResource (sionyw)', () => {
    it('refreshes once for ten parallel calls with an expired token', async () => {
        loginAsSionyw()

        const results = await Promise.all(Array.from({ length: 10 }, () => sionyw.fetchProtectedResource('/api/x')))

        expect(results.every((r) => r.status === 200)).toBe(true)
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(1)
        expect(mocks.discovery).toHaveBeenCalledTimes(1)
        expect(fetchMock).toHaveBeenCalledTimes(10)
        for(let i = 0; i < 10; i++){
            expect(fetchMock.mock.calls[i][0]).toBe(HUB + '/api/x')
            expect(authHeader(i)).toBe('Bearer access-1')
        }
    })

    it('returns 403 without throwing or using the network when oauthData.json is missing', async () => {
        localStorage.setItem('sionywActive', 'true')

        const res = await sionyw.fetchProtectedResource('/api/x')

        expect(res.status).toBe(403)
        expect(fetchMock).not.toHaveBeenCalled()
        expect(mocks.discovery).not.toHaveBeenCalled()
        expect(mocks.refreshTokenGrant).not.toHaveBeenCalled()
    })

    it('returns 403 and does not call the resource when the refresh token is revoked', async () => {
        loginAsSionyw()
        mocks.refreshTokenGrant.mockRejectedValue(revokedError())

        const res = await sionyw.fetchProtectedResource('/api/x')

        expect(res.status).toBe(403)
        expect(fetchMock).not.toHaveBeenCalled()
        // invalid_grant is final: no second attempt
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(1)
    })

    it('treats a ResponseBodyError-like invalid_grant with a generic message as revoked', async () => {
        loginAsSionyw()
        const error = revokedError()
        expect(error.message).not.toContain('invalid_grant')
        mocks.refreshTokenGrant.mockRejectedValue(error)
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

        const res = await sionyw.fetchProtectedResource('/api/x')

        expect(res.status).toBe(403)
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(1)
        // revocation is not logged as a refresh failure
        expect(consoleError).not.toHaveBeenCalled()
    })

    it('returns 403 on a network error and tries again on a later call', async () => {
        loginAsSionyw()
        vi.spyOn(console, 'error').mockImplementation(() => {})
        mocks.refreshTokenGrant.mockRejectedValue(new TypeError('fetch failed'))

        const first = await sionyw.fetchProtectedResource('/api/x')

        expect(first.status).toBe(403)
        expect(fetchMock).not.toHaveBeenCalled()
        const callsAfterFirst = mocks.refreshTokenGrant.mock.calls.length
        expect(callsAfterFirst).toBeGreaterThanOrEqual(1)
        expect(callsAfterFirst).toBeLessThanOrEqual(2)

        mocks.refreshTokenGrant.mockResolvedValue({ access_token: 'access-ok', expires_in: 3600 })
        const second = await sionyw.fetchProtectedResource('/api/x')

        expect(second.status).toBe(200)
        expect(mocks.refreshTokenGrant.mock.calls.length).toBe(callsAfterFirst + 1)
        expect(authHeader(0)).toBe('Bearer access-ok')
    })

    it('does not log token material when a refresh fails', async () => {
        loginAsSionyw()
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        mocks.refreshTokenGrant.mockRejectedValue(Object.assign(new Error('boom refresh-1'), {
            name: 'OperationProcessingError',
        }))

        await sionyw.fetchProtectedResource('/api/x')

        const logged = JSON.stringify(consoleError.mock.calls)
        expect(logged).not.toContain('refresh-1')
        expect(logged).not.toContain('secret-1')
    })

    it('forces one refresh and retries on invalid_token', async () => {
        loginAsSionyw()
        fetchMock
            .mockImplementationOnce(async () => invalidTokenResponse())
            .mockImplementation(async () => new Response('ok', { status: 200 }))

        const res = await sionyw.fetchProtectedResource('/api/x')

        expect(res.status).toBe(200)
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(2)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(authHeader(0)).toBe('Bearer access-1')
        expect(authHeader(1)).toBe('Bearer access-2')
    })

    it('never retries more than 3 times', async () => {
        loginAsSionyw()
        fetchMock.mockImplementation(async () => invalidTokenResponse())

        const res = await sionyw.fetchProtectedResource('/api/x')

        expect(res.status).toBe(403)
        // first request + 3 retries
        expect(fetchMock).toHaveBeenCalledTimes(4)
        // initial refresh + one forced refresh per retry
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(4)
    })

    it('does not rewrite oauthData.json when the refresh response has no refresh_token', async () => {
        loginAsSionyw()
        const before = localStorage.getItem('oauthData.json')
        const setItem = vi.spyOn(localStorage, 'setItem')

        await sionyw.fetchProtectedResource('/api/x')

        expect(setItem.mock.calls.filter(([key]) => key === 'oauthData.json')).toHaveLength(0)
        expect(localStorage.getItem('oauthData.json')).toBe(before)
    })

    it('rewrites oauthData.json when the refresh response has a new refresh_token', async () => {
        loginAsSionyw()
        mocks.refreshTokenGrant.mockResolvedValue({
            access_token: 'access-x',
            refresh_token: 'refresh-2',
            expires_in: 3600,
        })

        await sionyw.fetchProtectedResource('/api/x')

        expect(readStoredOauthData()).toEqual({
            refresh_token: 'refresh-2',
            client_id: 'client-1',
            client_secret: 'secret-1',
        })
    })

    it('refreshes only when less than 60 seconds remain', async () => {
        loginAsSionyw()
        const start = Date.now()
        const now = vi.spyOn(Date, 'now').mockReturnValue(start)

        await sionyw.fetchProtectedResource('/api/x')
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(1)

        // 120 s left: no refresh
        now.mockReturnValue(start + (3600 - 120) * 1000)
        await sionyw.fetchProtectedResource('/api/x')
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(1)

        // 30 s left: refresh
        now.mockReturnValue(start + (3600 - 30) * 1000)
        await sionyw.fetchProtectedResource('/api/x')
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(2)
    })

    it('assumes one hour when the refresh response has no expires_in', async () => {
        loginAsSionyw()
        mocks.refreshTokenGrant.mockResolvedValue({ access_token: 'access-x' })
        const start = Date.now()
        const now = vi.spyOn(Date, 'now').mockReturnValue(start)

        await sionyw.fetchProtectedResource('/api/x')
        now.mockReturnValue(start + 30 * 60 * 1000)
        await sionyw.fetchProtectedResource('/api/x')
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(1)

        now.mockReturnValue(start + (3600 - 30) * 1000)
        await sionyw.fetchProtectedResource('/api/x')
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(2)
    })

    it('refreshes once when five parallel calls get 403 for the same token', async () => {
        loginAsSionyw()
        await sionyw.fetchProtectedResource('/api/x')
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(1)

        fetchMock.mockImplementation(async (url, init) => {
            const auth = new Headers(init.headers).get('Authorization')
            return auth === 'Bearer access-1' ? invalidTokenResponse() : new Response('ok', { status: 200 })
        })

        const results = await Promise.all(Array.from({ length: 5 }, () => sionyw.fetchProtectedResource('/api/x')))

        expect(results.every((r) => r.status === 200)).toBe(true)
        expect(mocks.refreshTokenGrant).toHaveBeenCalledTimes(2)
    })

    it('keeps headers passed as a Headers instance and adds Authorization', async () => {
        loginAsSionyw()

        await sionyw.fetchProtectedResource('/api/x', {
            method: 'POST',
            headers: new Headers({ 'x-risu-key': 'k', 'content-type': 'application/octet-stream' }),
        })

        const headers = new Headers(fetchMock.mock.calls[0][1].headers)
        expect(headers.get('x-risu-key')).toBe('k')
        expect(headers.get('content-type')).toBe('application/octet-stream')
        expect(headers.get('Authorization')).toBe('Bearer access-1')
        expect(fetchMock.mock.calls[0][1].method).toBe('POST')
    })

    it('uses x-risu-auth for a legacy token without the sionyw marker', async () => {
        mocks.DBState.db = { account: { token: 'legacy-token', id: 'u', data: {} } }
        storeOauthData()

        await sionyw.fetchProtectedResource('/api/x', { headers: { 'x-risu-key': 'k' } })

        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'x-risu-auth': 'legacy-token', 'x-risu-key': 'k' })
        expect(mocks.discovery).not.toHaveBeenCalled()
        expect(mocks.refreshTokenGrant).not.toHaveBeenCalled()
    })

    it('prefers sionyw (marker in localStorage) over a fallbackRisuToken before the database is loaded', async () => {
        mocks.DBState.db = undefined
        loginAsSionyw()
        localStorage.setItem('fallbackRisuToken', JSON.stringify({ token: 'legacy-token' }))

        await sionyw.fetchProtectedResource('/api/account/read/abc')

        const headers = new Headers(fetchMock.mock.calls[0][1].headers)
        expect(headers.get('Authorization')).toBe('Bearer access-1')
        expect(headers.get('x-risu-auth')).toBeNull()
    })

    it('prefers sionyw over a legacy token in the database when sionyw is active', async () => {
        mocks.DBState.db = { account: { token: 'legacy-token', id: 'u', data: {}, sionyw: true } }
        storeOauthData()
        localStorage.setItem('sionywActive', 'true')

        await sionyw.fetchProtectedResource('/api/x')

        const headers = new Headers(fetchMock.mock.calls[0][1].headers)
        expect(headers.get('Authorization')).toBe('Bearer access-1')
        expect(headers.get('x-risu-auth')).toBeNull()
    })

    it('does not count the database flag alone as a sionyw login on this device', () => {
        mocks.DBState.db = { account: { token: '', id: 'u', data: {}, sionyw: true } }

        expect(sionyw.isSionywActive()).toBe(false)
        expect(sionyw.needsSionywLoginOnThisDevice()).toBe(true)

        localStorage.setItem('sionywActive', 'true')
        expect(sionyw.isSionywActive()).toBe(true)
        expect(sionyw.needsSionywLoginOnThisDevice()).toBe(false)
    })
})

describe('fetchSionywUsername', () => {
    const USERINFO = 'https://account.sionyw.com/account/api/oauth/userinfo'

    function loggedIn(scope?: string){
        storeOauthData()
        localStorage.setItem('sionywActive', 'true')
        mocks.refreshTokenGrant.mockImplementation(async () => ({
            access_token: `access-${++tokenCounter}`,
            expires_in: 3600,
            ...(scope === undefined ? {} : { scope }),
        }))
    }

    it('reads preferred_username from /userinfo with the access token', async () => {
        loggedIn('openid profile risuai refresh_token')
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ sub: 's:normal:1', preferred_username: ' alice ', nickname: 'alice' })))

        await expect(sionyw.fetchSionywUsername()).resolves.toBe('alice')

        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(fetchMock.mock.calls[0][0]).toBe(USERINFO)
        expect(authHeader(0)).toBe('Bearer access-1')
    })

    it('skips /userinfo for a login from before the profile scope', async () => {
        loggedIn('risuai refresh_token')

        await expect(sionyw.fetchSionywUsername()).resolves.toBeNull()
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('skips /userinfo when the refresh does not say the scope', async () => {
        loggedIn()

        await expect(sionyw.fetchSionywUsername()).resolves.toBeNull()
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('returns null for an answer without the name (openid without profile)', async () => {
        loggedIn('openid profile risuai refresh_token')
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ sub: 's:normal:1' })))

        await expect(sionyw.fetchSionywUsername()).resolves.toBeNull()
    })

    it('refreshes once on an expired token, then reads the name', async () => {
        loggedIn('openid profile risuai refresh_token')
        fetchMock
            .mockResolvedValueOnce(new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ preferred_username: 'alice' })))

        await expect(sionyw.fetchSionywUsername()).resolves.toBe('alice')
        expect(authHeader(1)).toBe('Bearer access-2')
    })

    it('returns null without a sionyw login', async () => {
        await expect(sionyw.fetchSionywUsername()).resolves.toBeNull()
        expect(mocks.refreshTokenGrant).not.toHaveBeenCalled()
    })
})

interface FakePopup {
    closed: boolean
    close: ReturnType<typeof vi.fn>
    focus: ReturnType<typeof vi.fn>
    location: { href: string }
}

function makePopup(): FakePopup {
    const popup: FakePopup = {
        closed: false,
        close: vi.fn(() => { popup.closed = true }),
        focus: vi.fn(),
        location: { href: 'about:blank' },
    }
    return popup
}

describe('loginToSionyw', () => {
    let listeners: ((event: any) => void)[]
    let addSpy: ReturnType<typeof vi.spyOn>
    let removeSpy: ReturnType<typeof vi.spyOn>
    let popups: FakePopup[]

    beforeEach(() => {
        listeners = []
        popups = []
        const realAdd = window.addEventListener.bind(window)
        const realRemove = window.removeEventListener.bind(window)
        addSpy = vi.spyOn(window, 'addEventListener').mockImplementation((type: string, fn: any, opts?: any) => {
            if(type === 'message'){
                listeners.push(fn)
                return
            }
            realAdd(type, fn, opts)
        })
        removeSpy = vi.spyOn(window, 'removeEventListener').mockImplementation((type: string, fn: any, opts?: any) => {
            if(type === 'message'){
                listeners = listeners.filter((l) => l !== fn)
                return
            }
            realRemove(type, fn, opts)
        })
        vi.spyOn(window, 'open').mockImplementation(() => {
            const popup = makePopup()
            popups.push(popup)
            return popup as any
        })
        let stateCounter = 0
        mocks.randomState.mockImplementation(() => `state-${++stateCounter}`)
        mocks.buildAuthorizationUrl.mockImplementation((_config, params) => {
            const url = new URL('https://account.sionyw.com/authorize')
            url.searchParams.set('state', params.state)
            return url
        })
        mocks.fetchNative.mockImplementation(async () => new Response(JSON.stringify({
            client_id: 'client-new',
            client_secret: 'secret-new',
        }), { status: 201 }))
        mocks.authorizationCodeGrant.mockResolvedValue({
            access_token: 'access-login',
            refresh_token: 'refresh-login',
            expires_in: 3600,
        })
        mocks.saveKeypairStore.mockResolvedValue(true)
    })

    async function waitForListener(count = 1){
        await vi.waitFor(() => expect(addSpy.mock.calls.filter(([t]) => t === 'message').length).toBeGreaterThanOrEqual(count))
        const calls = addSpy.mock.calls.filter(([t]) => t === 'message')
        return calls[count - 1][1] as (event: any) => void
    }

    function send(listener: (event: any) => void, popup: FakePopup, data: any, origin = SIONYW_ORIGIN){
        listener({ origin, source: popup, data })
    }

    it('opens the popup before the first await and navigates it to the authorize URL', async () => {
        let resolveDiscovery: (v: any) => void
        mocks.discovery.mockImplementation(() => new Promise((resolve) => { resolveDiscovery = resolve }))

        const login = sionyw.loginToSionyw()

        expect(window.open).toHaveBeenCalledWith('about:blank', '_blank')
        expect(mocks.discovery).toHaveBeenCalledTimes(1)
        resolveDiscovery({ serverMetadata: () => metadata })

        const listener = await waitForListener()
        expect(popups[0].location.href).toBe('https://account.sionyw.com/authorize?state=state-1')

        send(listener, popups[0], { code: 'code-1', state: 'state-1' })
        await expect(login).resolves.toBe(true)
    })

    it('logs in: stores oauthData.json and the key once, and resolves true', async () => {
        const setItem = vi.spyOn(localStorage, 'setItem')
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        send(listener, popups[0], { code: 'code-1', state: 'state-1' })

        await expect(login).resolves.toBe(true)
        expect(setItem.mock.calls.filter(([key]) => key === 'oauthData.json')).toHaveLength(1)
        expect(readStoredOauthData()).toEqual({
            refresh_token: 'refresh-login',
            client_id: 'client-new',
            client_secret: 'secret-new',
        })
        expect(mocks.saveKeypairStore).toHaveBeenCalledTimes(1)
        expect(mocks.saveKeypairStore.mock.calls[0][0]).toBe('')
        expect(mocks.authorizationCodeGrant).toHaveBeenCalledTimes(1)
        const [, callbackUrl, checks] = mocks.authorizationCodeGrant.mock.calls[0]
        expect(callbackUrl.searchParams.get('code')).toBe('code-1')
        expect(callbackUrl.searchParams.get('state')).toBe('state-1')
        expect(checks).toEqual({ pkceCodeVerifier: 'verifier', expectedState: 'state-1' })
        // only one discovery request per login
        expect(mocks.discovery).toHaveBeenCalledTimes(1)
        // the DPoP handle is built from the registered client's config
        expect(mocks.getDPoPHandle.mock.calls[0][0].clientId).toBe('client-new')
        expect(removeSpy).toHaveBeenCalledWith('message', listener)
        expect(popups[0].close).toHaveBeenCalled()

        // marked as the active login
        expect(localStorage.getItem('sionywActive')).toBe('true')
        expect(mocks.DBState.db.account).toMatchObject({ sionyw: true, token: '' })

        // the new access token is used right away, no refresh needed
        await sionyw.fetchProtectedResource('/api/x')
        expect(mocks.refreshTokenGrant).not.toHaveBeenCalled()
        expect(authHeader(0)).toBe('Bearer access-login')
    })

    it('keeps an existing legacy token on login but makes sionyw active', async () => {
        mocks.DBState.db = { account: { token: 'legacy-token', id: 'u', data: {} } }
        const login = sionyw.loginToSionyw()
        send(await waitForListener(), popups[0], { code: 'code-1', state: 'state-1' })
        await expect(login).resolves.toBe(true)

        expect(mocks.DBState.db.account).toMatchObject({ token: 'legacy-token', sionyw: true })
        expect(sionyw.isSionywActive()).toBe(true)
    })

    it('ignores messages from another window', async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        listener({ origin: SIONYW_ORIGIN, source: {}, data: { code: 'code-x', state: 'state-1' } })
        await Promise.resolve()

        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()
        expect(popups[0].close).not.toHaveBeenCalled()
        send(listener, popups[0], { code: 'code-1', state: 'state-1' })
        await expect(login).resolves.toBe(true)
    })

    it('ignores messages from another origin', async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        send(listener, popups[0], { code: 'code-x', state: 'state-1' }, 'https://evil.example')
        await Promise.resolve()

        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()
        send(listener, popups[0], { code: 'code-1', state: 'state-1' })
        await expect(login).resolves.toBe(true)
    })

    it('ignores messages with another state', async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        send(listener, popups[0], { code: 'code-x', state: 'old-state' })
        await Promise.resolve()

        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()
        send(listener, popups[0], { code: 'code-1', state: 'state-1' })
        await expect(login).resolves.toBe(true)
    })

    it('handles access_denied: removes the listener, closes the popup, resolves false', async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        send(listener, popups[0], { error: 'access_denied', error_description: 'The user denied access', state: 'state-1' })

        await expect(login).resolves.toBe(false)
        expect(removeSpy).toHaveBeenCalledWith('message', listener)
        expect(popups[0].close).toHaveBeenCalled()
        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringContaining('The user denied access'))
        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()
        expect(localStorage.getItem('oauthData.json')).toBeNull()
    })

    it('asks the sionyw page to offer the legacy login', async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        expect(mocks.buildAuthorizationUrl.mock.calls[0][1]).toMatchObject({
            response_mode: 'web_message',
            legacy_login: 'allowed',
            state: 'state-1',
            scope: 'openid profile risuai refresh_token',
        })
        send(listener, popups[0], { code: 'code-1', state: 'state-1' })
        await expect(login).resolves.toBe(true)
    })

    it("resolves 'legacy' without an error when the user picks the legacy login", async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        send(listener, popups[0], { error: 'legacy_login', state: 'state-1' })

        await expect(login).resolves.toBe('legacy')
        expect(mocks.alertError).not.toHaveBeenCalled()
        expect(removeSpy).toHaveBeenCalledWith('message', listener)
        expect(popups[0].close).toHaveBeenCalled()
        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()
        expect(localStorage.getItem('oauthData.json')).toBeNull()
        expect(localStorage.getItem('sionywActive')).toBeNull()
    })

    it('ignores a legacy_login message with another state', async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        send(listener, popups[0], { error: 'legacy_login', state: 'old-state' })
        send(listener, popups[0], { code: 'code-1', state: 'state-1' })

        await expect(login).resolves.toBe(true)
    })

    it('resolves false and removes the listener when the user closes the popup', async () => {
        const login = sionyw.loginToSionyw()
        const listener = await waitForListener()

        popups[0].closed = true

        await expect(login).resolves.toBe(false)
        expect(removeSpy).toHaveBeenCalledWith('message', listener)
        expect(mocks.alertError).not.toHaveBeenCalled()
    })

    it('times out after 10 minutes', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
        const login = sionyw.loginToSionyw()
        let listener: any
        for(let i = 0; i < 200 && !listener; i++){
            await new Promise((resolve) => setImmediate(resolve))
            listener = addSpy.mock.calls.find(([t]) => t === 'message')?.[1]
        }
        expect(listener).toBeTruthy()

        await vi.advanceTimersByTimeAsync(10 * 60 * 1000)

        await expect(login).resolves.toBe(false)
        expect(removeSpy).toHaveBeenCalledWith('message', listener)
        expect(popups[0].close).toHaveBeenCalled()
    })

    it('cancels the previous login when a second one starts; only one exchange happens', async () => {
        const first = sionyw.loginToSionyw()
        const firstListener = await waitForListener(1)

        const second = sionyw.loginToSionyw()
        await expect(first).resolves.toBe(false)
        expect(removeSpy).toHaveBeenCalledWith('message', firstListener)
        expect(popups[0].close).toHaveBeenCalled()

        const secondListener = await waitForListener(2)
        // a late message to the first attempt is ignored
        send(firstListener, popups[0], { code: 'code-old', state: 'state-1' })
        send(secondListener, popups[1], { code: 'code-2', state: 'state-2' })

        await expect(second).resolves.toBe(true)
        expect(mocks.authorizationCodeGrant).toHaveBeenCalledTimes(1)
        expect(mocks.authorizationCodeGrant.mock.calls[0][1].searchParams.get('code')).toBe('code-2')
    })

    it('closes the popup and reports an error when registration fails', async () => {
        mocks.fetchNative.mockResolvedValue(new Response('{"error":"invalid_client_metadata"}', { status: 400 }))

        const login = sionyw.loginToSionyw()

        await expect(login).resolves.toBe(false)
        expect(popups[0].close).toHaveBeenCalled()
        expect(popups[0].location.href).toBe('about:blank')
        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringContaining('400'))
        expect(addSpy.mock.calls.filter(([t]) => t === 'message')).toHaveLength(0)
    })

    it('reports a failed code exchange and does not store anything', async () => {
        mocks.authorizationCodeGrant.mockRejectedValue(Object.assign(new Error('server responded with an error in the response body'), {
            name: 'ResponseBodyError',
            error: 'invalid_grant',
        }))
        const login = sionyw.loginToSionyw()
        send(await waitForListener(), popups[0], { code: 'code-1', state: 'state-1' })

        await expect(login).resolves.toBe(false)
        expect(mocks.alertError).toHaveBeenCalledTimes(1)
        expect(mocks.saveKeypairStore).not.toHaveBeenCalled()
        expect(localStorage.getItem('oauthData.json')).toBeNull()
        expect(localStorage.getItem('sionywActive')).toBeNull()
    })

    it('shows the server error_description, such as a clock hint', async () => {
        mocks.authorizationCodeGrant.mockRejectedValue(Object.assign(new Error('server responded with an error in the response body'), {
            name: 'ResponseBodyError',
            error: 'invalid_dpop_proof',
            error_description: 'DPoP proof iat is out of range; check the device clock',
        }))
        const login = sionyw.loginToSionyw()
        send(await waitForListener(), popups[0], { code: 'code-1', state: 'state-1' })

        await expect(login).resolves.toBe(false)
        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringContaining('check the device clock'))
    })

    it('reports a blocked popup and does not poll', async () => {
        vi.mocked(window.open).mockReturnValue(null)
        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')

        await expect(sionyw.loginToSionyw()).resolves.toBe(false)

        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringMatching(/popup blocked/i))
        expect(setIntervalSpy).not.toHaveBeenCalled()
        expect(mocks.discovery).not.toHaveBeenCalled()
    })
})

describe('clearSionywCredentials', () => {
    it('removes in-memory tokens, the marker, oauthData.json and the DPoP key', async () => {
        loginAsSionyw()
        mocks.DBState.db = { account: { token: '', id: 'u', data: {}, sionyw: true } }
        await sionyw.fetchProtectedResource('/api/x')

        await sionyw.clearSionywCredentials()

        expect(localStorage.getItem('sionywActive')).toBeNull()
        expect(localStorage.getItem('oauthData.json')).toBeNull()
        expect(mocks.deleteKeypairStore).toHaveBeenCalledWith('')
        expect(mocks.deleteKeypairStore).not.toHaveBeenCalledWith('node')
        expect(mocks.DBState.db.account.sionyw).toBe(false)

        // the old access token is gone: logged out means a clean 403
        localStorage.setItem('sionywActive', 'true')
        fetchMock.mockClear()
        const res = await sionyw.fetchProtectedResource('/api/x')
        expect(res.status).toBe(403)
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('POSTs the refresh token to revocation_endpoint from discovery before clearing local credentials', async () => {
        const REVOKE_URL = 'https://account.sionyw.com/account/api/oauth/revoke'
        mocks.discovery.mockImplementation(async (_url: URL, id: string, secret: string) => ({
            metadata: { ...metadata, revocation_endpoint: REVOKE_URL },
            clientId: id,
            clientSecret: secret,
            serverMetadata: () => ({ ...metadata, revocation_endpoint: REVOKE_URL }),
        }))
        loginAsSionyw()
        let oauthPresentDuringRevoke = false
        fetchMock.mockImplementation(async () => {
            oauthPresentDuringRevoke = localStorage.getItem('oauthData.json') !== null
            return new Response(null, { status: 200 })
        })

        await sionyw.clearSionywCredentials()

        expect(fetchMock).toHaveBeenCalledTimes(1)
        const [url, init] = fetchMock.mock.calls[0]
        expect(url).toBe(REVOKE_URL)
        expect(init.method).toBe('POST')
        expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
        const params = new URLSearchParams(init.body)
        expect(params.get('token')).toBe('refresh-1')
        expect(params.get('token_type_hint')).toBe('refresh_token')
        expect(params.get('client_id')).toBe('client-1')
        expect(params.get('client_secret')).toBe('secret-1')
        expect(oauthPresentDuringRevoke).toBe(true)
        expect(localStorage.getItem('oauthData.json')).toBeNull()
        expect(localStorage.getItem('sionywActive')).toBeNull()
    })

    it('still clears local credentials when revocation fails', async () => {
        const REVOKE_URL = 'https://account.sionyw.com/account/api/oauth/revoke'
        mocks.discovery.mockImplementation(async (_url: URL, id: string, secret: string) => ({
            metadata: { ...metadata, revocation_endpoint: REVOKE_URL },
            clientId: id,
            clientSecret: secret,
            serverMetadata: () => ({ ...metadata, revocation_endpoint: REVOKE_URL }),
        }))
        loginAsSionyw()
        fetchMock.mockRejectedValueOnce(new Error('offline'))

        await expect(sionyw.clearSionywCredentials()).resolves.toBeUndefined()

        expect(localStorage.getItem('oauthData.json')).toBeNull()
        expect(localStorage.getItem('sionywActive')).toBeNull()
        expect(mocks.deleteKeypairStore).toHaveBeenCalledWith('')
    })
})

describe('loginToSionyw (Tauri, deep link)', () => {
    let deepLinkHandlers: ((urls: string[]) => void)[]
    let unlistens: ReturnType<typeof vi.fn>[]

    beforeEach(async () => {
        mocks.isTauri = true
        vi.resetModules()
        sionyw = await import('./sionyw')
        deepLinkHandlers = []
        unlistens = []
        mocks.onOpenUrl.mockReset()
        mocks.onOpenUrl.mockImplementation(async (handler: (urls: string[]) => void) => {
            deepLinkHandlers.push(handler)
            const unlisten = vi.fn()
            unlistens.push(unlisten)
            return unlisten
        })
        mocks.openURL.mockReset()
        mocks.tauriWriteFile.mockReset()
        mocks.tauriWriteFile.mockResolvedValue(undefined)
        let stateCounter = 0
        mocks.randomState.mockImplementation(() => `state-${++stateCounter}`)
        mocks.buildAuthorizationUrl.mockImplementation((_config, params) => {
            const url = new URL('https://account.sionyw.com/authorize')
            for(const [k, v] of Object.entries(params)){
                url.searchParams.set(k, v as string)
            }
            return url
        })
        mocks.fetchNative.mockImplementation(async () => new Response(JSON.stringify({
            client_id: 'client-tauri',
            client_secret: 'secret-tauri',
        }), { status: 201 }))
        mocks.authorizationCodeGrant.mockResolvedValue({
            access_token: 'access-tauri',
            refresh_token: 'refresh-tauri',
            expires_in: 3600,
        })
        mocks.saveKeypairStore.mockResolvedValue(true)
        vi.spyOn(window, 'open')
        mocks.alertSelect.mockReset()
        mocks.alertSelect.mockImplementation((options: string[], display: string) => {
            mocks.alertStore.set({ type: 'select', msg: `__DISPLAY__${display}||${options.join('||')}` })
            return new Promise((resolve) => {
                const unsubscribe = mocks.alertStore.subscribe((value: any) => {
                    if(value.type === 'none'){
                        queueMicrotask(() => unsubscribe())
                        resolve(value.msg)
                    }
                })
            })
        })
    })

    function currentAlert(){
        let value: any
        mocks.alertStore.subscribe((v: any) => { value = v })()
        return value
    }

    afterEach(() => {
        mocks.isTauri = false
    })

    async function waitForBrowser(count = 1){
        await vi.waitFor(() => expect(mocks.openURL).toHaveBeenCalledTimes(count))
        return deepLinkHandlers[count - 1]
    }

    it('registers the risuailocal redirect and opens the system browser', async () => {
        const login = sionyw.loginToSionyw()
        await waitForBrowser()

        expect(window.open).not.toHaveBeenCalled()
        const registration = JSON.parse(mocks.fetchNative.mock.calls[0][1].body)
        expect(registration.redirect_uris).toEqual(['risuailocal://sionyw/callback'])
        const authUrl = new URL(mocks.openURL.mock.calls[0][0])
        expect(authUrl.searchParams.get('redirect_uri')).toBe('risuailocal://sionyw/callback')
        expect(authUrl.searchParams.get('legacy_login')).toBe('allowed')
        expect(authUrl.searchParams.get('state')).toBe('state-1')
        // plain query redirect: no web_message in the system browser
        expect(authUrl.searchParams.has('response_mode')).toBe(false)

        sionyw.clearSionywCredentials()
        await expect(login).resolves.toBe(false)
    })

    it('logs in from the deep link callback', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()

        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1&iss=https%3A%2F%2Faccount.sionyw.com%2F'])

        await expect(login).resolves.toBe(true)
        expect(mocks.authorizationCodeGrant).toHaveBeenCalledTimes(1)
        const [, callbackUrl, checks] = mocks.authorizationCodeGrant.mock.calls[0]
        expect(callbackUrl.protocol + '//' + callbackUrl.host + callbackUrl.pathname).toBe('risuailocal://sionyw/callback')
        expect(callbackUrl.searchParams.get('code')).toBe('code-1')
        expect(callbackUrl.searchParams.get('iss')).toBe('https://account.sionyw.com/')
        expect(checks).toEqual({ pkceCodeVerifier: 'verifier', expectedState: 'state-1' })
        expect(mocks.saveKeypairStore).toHaveBeenCalledTimes(1)
        expect(mocks.tauriWriteFile).toHaveBeenCalledTimes(1)
        expect(mocks.tauriWriteFile.mock.calls[0][0]).toBe('oauthData.json')
        expect(JSON.parse(new TextDecoder().decode(mocks.tauriWriteFile.mock.calls[0][1]))).toEqual({
            refresh_token: 'refresh-tauri',
            client_id: 'client-tauri',
            client_secret: 'secret-tauri',
        })
        expect(unlistens[0]).toHaveBeenCalled()
        expect(localStorage.getItem('sionywActive')).toBe('true')
    })

    it('accepts a trailing slash on the callback path', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()

        handler(['risuailocal://sionyw/callback/?code=code-1&state=state-1'])

        await expect(login).resolves.toBe(true)
    })

    it('ignores other deep links and callbacks with another state', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()

        handler(['risuailocal://realm/abc', 'risuailocal://sionyw/other?code=x&state=state-1', 'not a url'])
        handler(['risuailocal://sionyw/callback?code=code-old&state=old-state'])
        await Promise.resolve()
        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()

        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1'])
        await expect(login).resolves.toBe(true)
        expect(mocks.authorizationCodeGrant).toHaveBeenCalledTimes(1)
    })

    it('resolves legacy without an error when the user picks the legacy login', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()

        handler(['risuailocal://sionyw/callback?error=legacy_login&error_description=x&state=state-1'])

        await expect(login).resolves.toBe('legacy')
        expect(mocks.alertError).not.toHaveBeenCalled()
        expect(unlistens[0]).toHaveBeenCalled()
        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()
    })

    it('reports an error answer', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()

        handler(['risuailocal://sionyw/callback?error=access_denied&error_description=Denied&state=state-1'])

        await expect(login).resolves.toBe(false)
        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringContaining('Denied'))
        expect(mocks.tauriWriteFile).not.toHaveBeenCalled()
    })

    it('handles only the first callback when the deep link arrives twice', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()

        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1'])
        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1'])

        await expect(login).resolves.toBe(true)
        expect(mocks.authorizationCodeGrant).toHaveBeenCalledTimes(1)
    })

    it('a second login cancels the first one and stops listening for it', async () => {
        const first = sionyw.loginToSionyw()
        const firstHandler = await waitForBrowser(1)

        const second = sionyw.loginToSionyw()
        await expect(first).resolves.toBe(false)
        expect(unlistens[0]).toHaveBeenCalled()

        const secondHandler = await waitForBrowser(2)
        firstHandler(['risuailocal://sionyw/callback?code=code-old&state=state-1'])
        secondHandler(['risuailocal://sionyw/callback?code=code-2&state=state-2'])

        await expect(second).resolves.toBe(true)
        expect(mocks.authorizationCodeGrant).toHaveBeenCalledTimes(1)
        expect(mocks.authorizationCodeGrant.mock.calls[0][1].searchParams.get('code')).toBe('code-2')
    })

    it('times out after 10 minutes and stops listening', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
        const login = sionyw.loginToSionyw()
        for(let i = 0; i < 200 && mocks.openURL.mock.calls.length === 0; i++){
            await new Promise((resolve) => setImmediate(resolve))
        }
        expect(mocks.openURL).toHaveBeenCalledTimes(1)

        await vi.advanceTimersByTimeAsync(10 * 60 * 1000)

        await expect(login).resolves.toBe(false)
        expect(unlistens[0]).toHaveBeenCalled()
        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringMatching(/timed out/i))
    })

    it('reports registration failures without opening the browser', async () => {
        mocks.fetchNative.mockResolvedValue(new Response('{}', { status: 400 }))

        await expect(sionyw.loginToSionyw()).resolves.toBe(false)

        expect(mocks.openURL).not.toHaveBeenCalled()
        expect(mocks.onOpenUrl).not.toHaveBeenCalled()
        expect(mocks.alertError).toHaveBeenCalledWith(expect.stringContaining('400'))
    })
    it('shows a waiting message with Cancel, and removes it when the login finishes', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()
        await vi.waitFor(() => expect(mocks.alertSelect).toHaveBeenCalledTimes(1))
        expect(mocks.alertSelect).toHaveBeenCalledWith(['Cancel'], expect.stringMatching(/browser/i))
        expect(currentAlert().type).toBe('select')

        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1'])

        await expect(login).resolves.toBe(true)
        expect(currentAlert().type).toBe('none')
    })

    it('Cancel ends the login right away and stops listening', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()
        await vi.waitFor(() => expect(mocks.alertSelect).toHaveBeenCalledTimes(1))

        mocks.alertStore.set({ type: 'none', msg: '0' })

        await expect(login).resolves.toBe(false)
        expect(unlistens[0]).toHaveBeenCalled()
        expect(mocks.alertError).not.toHaveBeenCalled()
        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1'])
        expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled()
    })

    it('leaves another alert alone when the login finishes', async () => {
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()
        await vi.waitFor(() => expect(mocks.alertSelect).toHaveBeenCalledTimes(1))
        // something else replaced the waiting message meanwhile
        mocks.alertStore.set({ type: 'ask', msg: 'other question' })

        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1'])

        await expect(login).resolves.toBe(true)
        expect(currentAlert()).toEqual({ type: 'ask', msg: 'other question' })
    })

    it('fails right away when the browser cannot be opened', async () => {
        mocks.openURL.mockRejectedValue(new Error('open failed'))

        await expect(sionyw.loginToSionyw()).resolves.toBe(false)

        expect(mocks.alertError).toHaveBeenCalledTimes(1)
        expect(mocks.alertSelect).not.toHaveBeenCalled()
        expect(unlistens[0]).toHaveBeenCalled()
    })

    it('does not activate a login that was cancelled while it was being stored', async () => {
        let resolveWrite: () => void
        mocks.tauriWriteFile.mockImplementation(() => new Promise<void>((resolve) => { resolveWrite = resolve }))
        const login = sionyw.loginToSionyw()
        const handler = await waitForBrowser()

        handler(['risuailocal://sionyw/callback?code=code-1&state=state-1'])
        await vi.waitFor(() => expect(mocks.tauriWriteFile).toHaveBeenCalled())
        const cleared = sionyw.clearSionywCredentials()
        resolveWrite()
        await cleared

        await expect(login).resolves.toBe(false)
        expect(localStorage.getItem('sionywActive')).toBeNull()
        mocks.tauriReadFile.mockRejectedValue(new Error('not found'))
        const res = await sionyw.fetchProtectedResource('/api/x')
        expect(res.status).toBe(403)
        expect(fetchMock).not.toHaveBeenCalled()
    })
})
