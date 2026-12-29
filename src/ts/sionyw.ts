import { hubURL } from "./characterCards";
import { fetchNative, openURL } from "./globalApi.svelte";
import { DBState, alertStore } from "./stores.svelte";
import { readFile, BaseDirectory, writeFile, remove } from "@tauri-apps/plugin-fs";
import { isTauri } from "src/ts/platform"
import * as client from 'openid-client'
import { deleteKeypairStore, getKeypairStore, saveKeypairStore } from "./util";
import { alertError, alertSelect } from "./alert";
import { get } from "svelte/store";
import { onOpenUrl } from "@tauri-apps/plugin-deep-link";

const SIONYW_ISSUER = 'https://account.sionyw.com/'
const SIONYW_ORIGIN = 'https://account.sionyw.com'
const SIONYW_REDIRECT_URI = 'risuai://sionyw/callback'
/** Tauri: the deep link scheme the app registers (tauri.conf.json plugins.deep-link) */
const SIONYW_TAURI_REDIRECT_URI = 'risuailocal://sionyw/callback'
/** openid + profile: /userinfo answers the username (logins from before keep their old scope) */
const SIONYW_SCOPE = 'openid profile risuai refresh_token'
const SIONYW_USERINFO_URL = SIONYW_ORIGIN + '/account/api/oauth/userinfo'
const OAUTH_DATA_FILE = 'oauthData.json'
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000
const POPUP_POLL_MS = 500
const REFRESH_MARGIN_MS = 60000
const MAX_RESOURCE_RETRIES = 3
const MAX_REFRESH_ATTEMPTS = 2
const REVOKE_TIMEOUT_MS = 4000

/**
 * localStorage key that marks sionyw as the active login.
 * It is kept in localStorage (not only in the database) because with cloud sync on,
 * the database itself is loaded through fetchProtectedResource before DBState.db exists.
 */
export const SIONYW_ACTIVE_KEY = 'sionywActive'

let accessToken = ''
let refreshToken = ''
let tokenExpiry = 0 // Unix timestamp in milliseconds
/** the scope the current access token was granted */
let grantedScope = ''
let refreshPromise: Promise<RefreshResult> | null = null
const configCache = new Map<string, Promise<client.Configuration>>()

interface SionywOauthData {
    refresh_token: string;
    client_id: string;
    client_secret: string;
}

interface ProtectedResourceArg {
    retries?: number;
    forceRefresh?: boolean;
    /** access token that was rejected; a refresh is skipped if the token has already changed */
    failedToken?: string;
}

interface RefreshResult {
    ok: boolean
    /** why the refresh failed; used as the 403 body */
    reason?: string
}

function getHub(){
    return hubURL
}

/**
 * True when the user logged in with sionyw on this device; sionyw then wins over a legacy token.
 * Only this device's marker counts: `db.account.sionyw` travels with the database (backups, sync)
 * to devices that have no sionyw login.
 */
export function isSionywActive(){
    try {
        return localStorage.getItem(SIONYW_ACTIVE_KEY) === 'true'
    } catch (error) {
        return false
    }
}

/** The database says sionyw, but this device has no sionyw login (e.g. a backup from another device). */
export function needsSionywLoginOnThisDevice(){
    return DBState.db?.account?.sionyw === true && !isSionywActive()
}

//These might look unsecure in first glance,
//But we use DPoP tokens which are bound to a keypair stored in indexedDB,
//making it hard to intercept the tokens even if access_token and refresh_token are stored in localStorage or filesystem.

export async function fetchProtectedResource(url: string, options: RequestInit = {}, arg:ProtectedResourceArg = {}) {
    //risuAuth is for backward compatibility, which is unsecurely stored in localStorage
    //if risuAuth is empty string, it means we should use the safely stored tokens

    const hub = getHub()
    if(url.startsWith('/')){
        url = hub + url
    }

    if(isSionywActive()){
        return fetchProtectedResourceSPA(url, options, arg)
    }

    let risuAuth = ''

    //this option is for development and debugging purposes only
    //for production, DBState.db.account.token should be removed entirely
    if(localStorage.getItem('ignoreRisuAuth') !== 'true'){
        risuAuth = DBState.db?.account?.token
        let fallBackRisuToken = localStorage.getItem("fallbackRisuToken")
        if(!risuAuth && fallBackRisuToken){
            try {
                const tokenObj = JSON.parse(fallBackRisuToken)
                risuAuth = tokenObj.token || ''
            } catch (error) {
                risuAuth = ''
            }
        }
    }

    if(risuAuth){
        return fetchProtectedResourceRisuAuthVersion(url, options, risuAuth, arg)
    }
    return fetchProtectedResourceSPA(url, options, arg)
}

const readFileInsecure = isTauri ? readFile : async (path:string, options:any) => {
    const data = localStorage.getItem(path)
    if(!data){
        throw new Error("File not found")
    }
    return Buffer.from(data, 'base64')
}

const writeFileUnSecure = isTauri ? writeFile : async (path:string, data:Uint8Array, options:any) => {
    localStorage.setItem(path, Buffer.from(data).toString('base64'))
}

const removeFileUnSecure = isTauri ? remove : async (path:string, options:any) => {
    localStorage.removeItem(path)
}

/** Reads oauthData.json; returns null when it is missing or invalid (logged out). */
async function readOauthData(): Promise<SionywOauthData | null> {
    try {
        const oauthDataText = await readFileInsecure(OAUTH_DATA_FILE, { baseDir: BaseDirectory.AppData })
        const oauthData = JSON.parse(new TextDecoder().decode(oauthDataText))
        if(
            !oauthData ||
            typeof oauthData.refresh_token !== 'string' || !oauthData.refresh_token ||
            typeof oauthData.client_id !== 'string' || !oauthData.client_id ||
            typeof oauthData.client_secret !== 'string'
        ){
            return null
        }
        return oauthData
    } catch (error) {
        return null
    }
}

async function writeOauthData(data: SionywOauthData){
    await writeFileUnSecure(OAUTH_DATA_FILE, new TextEncoder().encode(JSON.stringify({
        refresh_token: data.refresh_token,
        client_id: data.client_id,
        client_secret: data.client_secret,
    })), { baseDir: BaseDirectory.AppData })
}

/** Refresh when less than 60 seconds remain. */
function computeTokenExpiry(expiresIn: number | undefined){
    const seconds = typeof expiresIn === 'number' && Number.isFinite(expiresIn) ? expiresIn : 3600
    return Date.now() + seconds * 1000
}

function accessTokenUsable(){
    return !!accessToken && tokenExpiry - Date.now() >= REFRESH_MARGIN_MS
}

function clearInMemoryTokens(){
    accessToken = ''
    refreshToken = ''
    tokenExpiry = 0
    grantedScope = ''
}

/** Without a scope in the response, the granted scope is unchanged (RFC 6749 5.1). */
function updateGrantedScope(scope: unknown, fallback: string){
    grantedScope = typeof scope === 'string' ? scope : fallback
}

/** Discovery result per client, cached for the session. A failed discovery is not cached. */
function getClientConfig(oauthData: SionywOauthData){
    const cacheKey = oauthData.client_id
    let config = configCache.get(cacheKey)
    if(!config){
        config = client.discovery(
            new URL(SIONYW_ISSUER),
            oauthData.client_id,
            oauthData.client_secret
        )
        configCache.set(cacheKey, config)
        config.catch(() => {
            if(configCache.get(cacheKey) === config){
                configCache.delete(cacheKey)
            }
        })
    }
    return config
}

function isInvalidGrant(error: unknown){
    return (error as { error?: unknown })?.error === 'invalid_grant'
}

/** Describes an error without its response body, so no token material ends up in logs. */
function describeError(error: unknown){
    const e = error as { name?: unknown, error?: unknown, status?: unknown, message?: unknown }
    const parts = [e?.name, e?.error, e?.status].filter((v) => typeof v === 'string' || typeof v === 'number')
    if(parts.length === 0 && typeof e?.message === 'string'){
        parts.push(e.message)
    }
    return parts.join(' ') || 'unknown error'
}

/**
 * Single-flight refresh: parallel callers share one promise.
 * When failedToken is given and the access token has already been replaced, no refresh is done.
 */
function refreshAccessToken(failedToken?: string): Promise<RefreshResult> {
    if(refreshPromise){
        return refreshPromise
    }
    if(failedToken !== undefined && failedToken !== accessToken && accessTokenUsable()){
        return Promise.resolve({ ok: true })
    }
    const promise = doRefreshAccessToken().finally(() => {
        if(refreshPromise === promise){
            refreshPromise = null
        }
    })
    refreshPromise = promise
    return promise
}

async function doRefreshAccessToken(): Promise<RefreshResult> {
    const oauthData = await readOauthData()
    if(!oauthData){
        clearInMemoryTokens()
        return { ok: false, reason: "Not logged in" }
    }

    let dPoPKeyPair: CryptoKeyPair | null = null
    try {
        dPoPKeyPair = await getKeypairStore('')
    } catch (error) {
        dPoPKeyPair = null
    }
    if(!dPoPKeyPair){
        return { ok: false, reason: "No DPoP keys found" }
    }

    //check dpop keys are extractable
    const extractable = await crypto.subtle.exportKey("jwk", dPoPKeyPair.privateKey).then(() => true).catch(() => false)
    if(extractable){
        return { ok: false, reason: "DPoP keys are extractable" }
    }

    for(let attempt = 0; attempt < MAX_REFRESH_ATTEMPTS; attempt++){
        try {
            const config = await getClientConfig(oauthData)
            const DPoP = client.getDPoPHandle(config, dPoPKeyPair)

            const refreshedTokens: client.TokenEndpointResponse = await client.refreshTokenGrant(
                config,
                oauthData.refresh_token,
                undefined,
                { DPoP: DPoP }
            )

            if(!refreshedTokens?.access_token){
                throw new Error("No access token in refresh response")
            }

            accessToken = refreshedTokens.access_token
            tokenExpiry = computeTokenExpiry(refreshedTokens.expires_in)
            updateGrantedScope(refreshedTokens.scope, grantedScope)

            // The server does not rotate refresh tokens today; store a new one if it ever does
            const newRefresh = refreshedTokens.refresh_token
            refreshToken = newRefresh || oauthData.refresh_token
            if(newRefresh && newRefresh !== oauthData.refresh_token){
                await writeOauthData({
                    refresh_token: newRefresh,
                    client_id: oauthData.client_id,
                    client_secret: oauthData.client_secret,
                })
            }

            return { ok: true }
        } catch (error) {
            if(isInvalidGrant(error)){
                // Revoked, or the DPoP key does not match: the login is over
                clearInMemoryTokens()
                return { ok: false, reason: "Login expired" }
            }
            console.error("Failed to refresh Sionyw token:", describeError(error))
        }
    }
    return { ok: false, reason: "Failed to refresh login" }
}

//Tauri version of fetchProtectedResource
//We can contect javascript safely because its hard to intercept the requests in Tauri
async function fetchProtectedResourceSPA(url: string, options: RequestInit = {}, arg:ProtectedResourceArg = {}) {
    const retries = arg.retries ?? 0

    if(arg.forceRefresh || !accessTokenUsable()){
        const result = await refreshAccessToken(arg.forceRefresh ? arg.failedToken : undefined)
        if(!result.ok){
            return badLoginResponse(result.reason)
        }
        if(!accessToken){
            return badLoginResponse()
        }
    }

    const usedToken = accessToken
    const headers = new Headers(options.headers)
    headers.set('Authorization', `Bearer ${usedToken}`)

    const res = await fetch(url, {
        ...options,
        headers
    })

    if(res.headers.get('WWW-Authenticate')?.includes('invalid_token')){
        if(retries < MAX_RESOURCE_RETRIES){
            return fetchProtectedResourceSPA(url, options, {
                retries: retries + 1,
                forceRefresh: true,
                failedToken: usedToken
            })
        }
        else{
            return badLoginResponse()
        }
    }

    return res
}

function badLoginResponse(message = "Bad Login"){
    return new Response(message, {
        status: 403,
        headers: {
            "Access-Control-Allow-Origin": "*",
            "Content-Type": "text/plain",
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
            'WWW-Authenticate': `Bearer error="invalid_token", error_description="The access token is invalid or has expired"`,
        }
    })
}

async function fetchProtectedResourceRisuAuthVersion(url: string, options: RequestInit = {}, risuAuth: string, arg:ProtectedResourceArg = {}) {
    const res = await fetch(url, {
        ...options,
        headers: {
            'x-risu-auth': risuAuth,
            ...options.headers
        }
    })
    return res
}

/**
 * The sionyw username (preferred_username from /userinfo), or null when it is not available:
 * not logged in with sionyw, or a login from before the profile scope (the name comes with the next login).
 */
export async function fetchSionywUsername(): Promise<string | null> {
    if(!isSionywActive()){
        return null
    }
    try {
        if(!accessTokenUsable()){
            const result = await refreshAccessToken()
            if(!result.ok){
                return null
            }
        }
        // an old login has no openid/profile: /userinfo would refuse it, and a refresh does not add the scope
        const scopes = grantedScope.split(' ')
        if(!scopes.includes('openid') || !scopes.includes('profile')){
            return null
        }
        const res = await fetchProtectedResourceSPA(SIONYW_USERINFO_URL, { method: 'GET' })
        if(!res.ok){
            return null
        }
        const info = await res.json()
        const name = info?.preferred_username
        if(typeof name !== 'string' || !name.trim()){
            return null
        }
        return name.trim().slice(0, 100)
    } catch (error) {
        console.error("Failed to read the Sionyw username:", describeError(error))
        return null
    }
}

/** Marks sionyw as the active login. A legacy token, if any, is kept until logout. */
function activateSionywAccount(){
    localStorage.setItem(SIONYW_ACTIVE_KEY, 'true')
    const db = DBState.db
    if(!db){
        return
    }
    if(db.account){
        db.account.sionyw = true
        // the name of an earlier login; the next load reads this one's
        delete db.account.name
    }
    else{
        db.account = {
            token: '',
            id: '',
            data: {},
            sionyw: true,
        }
    }
}

async function revokeSionywRefreshToken(oauthData: SionywOauthData){
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    try {
        const timeout = new Promise<null>((resolve) => {
            timer = setTimeout(() => {
                controller.abort()
                resolve(null)
            }, REVOKE_TIMEOUT_MS)
        })
        const config = await Promise.race([getClientConfig(oauthData), timeout])
        const endpoint = config?.serverMetadata().revocation_endpoint
        if(typeof endpoint !== 'string' || !endpoint){
            return
        }
        const body = new URLSearchParams({
            token: oauthData.refresh_token,
            token_type_hint: 'refresh_token',
            client_id: oauthData.client_id,
        })
        if(oauthData.client_secret){
            body.set('client_secret', oauthData.client_secret)
        }
        await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
            signal: controller.signal,
        })
    } catch {
        // best-effort revocation; local credentials are still cleared
    } finally {
        if(timer !== undefined){
            clearTimeout(timer)
        }
    }
}

/**
 * Revokes the refresh token best-effort, then removes local sionyw credentials:
 * in-memory tokens, the active marker, oauthData.json and the DPoP key.
 * Does not touch DBState.db.account; the caller decides about that.
 */
export async function clearSionywCredentials(){
    activeLogin?.cancel()
    clearInMemoryTokens()
    const oauthData = await readOauthData()
    if(oauthData?.refresh_token && oauthData?.client_id){
        await revokeSionywRefreshToken(oauthData)
    }
    configCache.clear()
    localStorage.removeItem(SIONYW_ACTIVE_KEY)
    if(DBState.db?.account?.sionyw){
        DBState.db.account.sionyw = false
    }
    if(DBState.db?.account){
        delete DBState.db.account.name
    }
    try {
        await removeFileUnSecure(OAUTH_DATA_FILE, { baseDir: BaseDirectory.AppData })
    } catch (error) {}
    try {
        await deleteKeypairStore('')
    } catch (error) {}
}

let activeLogin: { cancel: () => void } | null = null

/**
 * true: logged in with sionyw. false: failed or cancelled.
 * 'legacy': the user chose the legacy Risu login on the sionyw page; the caller opens the legacy login.
 */
export type SionywLoginResult = boolean | 'legacy'

/** Starts a sionyw login and resolves when it has finished. */
export function loginToSionyw(): Promise<SionywLoginResult> {
    if(isTauri){
        return loginToSionywTauriVersion()
    }
    return loginToSionywSPAVersion()
}

/** An error whose message is shown to the user as is. */
class SionywLoginError extends Error {}

function loginErrorMessage(error: unknown){
    if(error instanceof SionywLoginError){
        return error.message
    }
    // the server's own explanation (e.g. "Check that your device clock is set correctly"); never token material
    const description = (error as { error_description?: unknown })?.error_description
    if(typeof description === 'string' && description){
        return `Sionyw login failed: ${description.slice(0, 300)}`
    }
    return `Sionyw login failed: ${describeError(error)}`
}

interface PreparedLogin {
    config: client.Configuration
    DPoP: client.DPoPHandle
    dPoPKeyPair: CryptoKeyPair
    clientId: string
    clientSecret: string
    codeVerifier: string
    state: string
    redirectUri: string
    authUrl: URL
}

/**
 * Discovery, dynamic client registration, DPoP key and PKCE for one login.
 * Returns null if the login was cancelled meanwhile; throws on failure.
 */
async function prepareLogin(redirectUri: string, responseMode: string | undefined, isCancelled: () => boolean): Promise<PreparedLogin | null> {
    // We should use Oauth2.1 with dynamic client registration
    const discovered = await client.discovery(
        new URL(SIONYW_ISSUER),
        'placeholder_client_id',
        'placeholder_secret'
    )
    if(isCancelled()){
        return null
    }
    const registrationEndpoint = discovered.serverMetadata().registration_endpoint
    if(!registrationEndpoint){
        throw new SionywLoginError("Sionyw login failed: no registration endpoint.")
    }
    const a = await fetchNative(registrationEndpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            client_name: 'Risuai Client',
            redirect_uris: [redirectUri],
            grant_types: ['refresh_token', 'authorization_code'],
            response_types: ['code'],
            scope: SIONYW_SCOPE,
        }),
        logFetch: false,
    })
    if(isCancelled()){
        return null
    }
    if(!a.ok){
        throw new SionywLoginError(`Sionyw client registration failed (HTTP ${a.status}).`)
    }
    const registration = await a.json()
    if(typeof registration?.client_id !== 'string' || !registration.client_id){
        throw new SionywLoginError("Sionyw client registration failed: invalid response.")
    }
    const clientId: string = registration.client_id
    const clientSecret: string = registration.client_secret ?? ''

    let dPoPKeyPair: CryptoKeyPair
    try {
        dPoPKeyPair = await crypto.subtle.generateKey(
            {
                name: 'Ed25519',
            },
            false,
            ["sign", "verify"],
        ) as CryptoKeyPair
    } catch (error) {
        console.warn("Ed25519 not supported, falling back to P-256 for DPoP keys")
        dPoPKeyPair = await crypto.subtle.generateKey(
            {
                name: "ECDSA",
                namedCurve: "P-256"
            },
            false,
            ["sign", "verify"],
        )
    }

    // Build the real client config from the metadata we already have, then the DPoP handle
    const config = new client.Configuration(discovered.serverMetadata(), clientId, clientSecret)
    const DPoP = client.getDPoPHandle(config, dPoPKeyPair)

    const codeVerifier: string = client.randomPKCECodeVerifier()
    const codeChallenge: string = await client.calculatePKCECodeChallenge(codeVerifier)
    const state: string = client.randomState()

    const parameters: Record<string, string> = {
        redirect_uri: redirectUri,
        scope: SIONYW_SCOPE,
        code_challenge_method: 'S256',
        code_challenge: codeChallenge,
        // lets the sionyw page offer the legacy Risu login; it then answers error=legacy_login
        legacy_login: 'allowed',
        state: state,
    }
    if(responseMode){
        parameters.response_mode = responseMode
    }
    const authUrl = client.buildAuthorizationUrl(config, parameters)

    return { config, DPoP, dPoPKeyPair, clientId, clientSecret, codeVerifier, state, redirectUri, authUrl }
}

interface AuthResponse {
    /** ignore: not an answer to this login. */
    kind: 'ignore' | 'legacy' | 'error' | 'code'
    code?: string
    iss?: string
    message?: string
}

/** Reads an authorization response (web_message data or callback query) for the login with this state. */
function readAuthResponse(data: Record<string, unknown> | null | undefined, state: string): AuthResponse {
    if(!data || typeof data !== 'object'){
        return { kind: 'ignore' }
    }
    // Ignore answers that belong to an older attempt
    if(data.state !== state){
        return { kind: 'ignore' }
    }
    if(data.error === 'legacy_login'){
        return { kind: 'legacy' }
    }
    if(data.error){
        const description = typeof data.error_description === 'string' ? data.error_description : String(data.error)
        return { kind: 'error', message: `Sionyw login failed: ${description}` }
    }
    if(typeof data.code !== 'string' || !data.code){
        return { kind: 'ignore' }
    }
    return { kind: 'code', code: data.code, iss: typeof data.iss === 'string' ? data.iss : undefined }
}

/**
 * Exchanges the code, then stores the DPoP key and oauthData.json and activates the login.
 * Returns false if the login was cancelled meanwhile; throws on failure.
 */
async function completeLogin(prepared: PreparedLogin, code: string, iss: string | undefined, isCancelled: () => boolean): Promise<boolean> {
    // The redirect_uri sent to the token endpoint must be exactly the registered one
    const callbackUrl = new URL(prepared.redirectUri)
    callbackUrl.searchParams.set('code', code)
    callbackUrl.searchParams.set('state', prepared.state)
    if(iss){
        callbackUrl.searchParams.set('iss', iss)
    }
    const exchanged: client.TokenEndpointResponse = await client.authorizationCodeGrant(
        prepared.config,
        callbackUrl,
        {
            pkceCodeVerifier: prepared.codeVerifier,
            expectedState: prepared.state,
        },
        undefined,
        {
            DPoP: prepared.DPoP
        }
    )
    if(isCancelled()){
        return false
    }
    if(!exchanged?.access_token || !exchanged?.refresh_token){
        throw new SionywLoginError("Sionyw login failed: incomplete token response.")
    }

    try {
        // Store DPoP key pair securely in indexedDB
        await saveKeypairStore('', prepared.dPoPKeyPair)

        // Store the refresh token
        await writeOauthData({
            refresh_token: exchanged.refresh_token,
            client_id: prepared.clientId,
            client_secret: prepared.clientSecret,
        })
    } catch (error) {
        throw new SionywLoginError(`Sionyw login failed: could not store the login (${describeError(error)}).`)
    }
    if(isCancelled()){
        return false
    }

    configCache.set(prepared.clientId, Promise.resolve(prepared.config))
    accessToken = exchanged.access_token
    refreshToken = exchanged.refresh_token
    tokenExpiry = computeTokenExpiry(exchanged.expires_in)
    updateGrantedScope(exchanged.scope, SIONYW_SCOPE)
    activateSionywAccount()
    return true
}

/**
 * Runs one login attempt: only one at a time (a new one cancels the old one), a 10 minute timeout,
 * and `cleanup` runs once when it settles.
 */
function runLoginAttempt(
    body: (attempt: { finish: (result: SionywLoginResult, error?: string) => void, isSettled: () => boolean, onCleanup: (fn: () => void) => void }) => Promise<void>
): Promise<SionywLoginResult> {
    return new Promise<SionywLoginResult>((resolve) => {
        let settled = false
        const cleanups: (() => void)[] = []

        const finish = (result: SionywLoginResult, error?: string) => {
            if(settled){
                return
            }
            settled = true
            clearTimeout(timeoutTimer)
            if(activeLogin === handle){
                activeLogin = null
            }
            for(const fn of cleanups){
                try {
                    fn()
                } catch (error) {}
            }
            if(error){
                alertError(error)
            }
            resolve(result)
        }

        const handle = { cancel: () => finish(false) }
        activeLogin = handle

        const timeoutTimer = setTimeout(() => {
            finish(false, "Sionyw login timed out.")
        }, LOGIN_TIMEOUT_MS)

        body({
            finish,
            isSettled: () => settled,
            onCleanup: (fn) => {
                if(settled){
                    fn()
                    return
                }
                cleanups.push(fn)
            },
        }).catch((error) => {
            finish(false, loginErrorMessage(error))
        })
    })
}

function loginToSionywSPAVersion(): Promise<SionywLoginResult> {
    // A new login cancels the previous one
    activeLogin?.cancel()

    // Open the popup synchronously, while the click's user activation is still valid
    const xWind = window.open('about:blank', '_blank')
    if(!xWind){
        alertError("Popup blocked. Allow popups for this site and try again.")
        return Promise.resolve(false)
    }

    return runLoginAttempt(async ({ finish, isSettled, onCleanup }) => {
        let exchanging = false

        const closePopup = () => {
            try {
                if(!xWind.closed){
                    xWind.close()
                }
            } catch (error) {}
        }
        onCleanup(closePopup)

        const pollTimer = setInterval(() => {
            if(!exchanging && xWind.closed){
                finish(false)
            }
        }, POPUP_POLL_MS)
        onCleanup(() => clearInterval(pollTimer))

        const prepared = await prepareLogin(SIONYW_REDIRECT_URI, 'web_message', isSettled)
        if(!prepared || isSettled()){
            return
        }

        const listener = (event: MessageEvent) => {
            if(isSettled() || exchanging){
                return
            }
            if(event.origin !== SIONYW_ORIGIN || event.source !== xWind){
                return
            }
            const response = readAuthResponse(event.data, prepared.state)
            switch(response.kind){
                case 'ignore':
                    return
                case 'legacy':
                    finish('legacy')
                    return
                case 'error':
                    finish(false, response.message)
                    return
            }
            window.removeEventListener('message', listener)
            exchanging = true
            closePopup()
            completeLogin(prepared, response.code, response.iss, isSettled).then((ok) => {
                if(ok){
                    finish(true)
                }
            }).catch((error) => {
                finish(false, loginErrorMessage(error))
            })
        }
        window.addEventListener('message', listener)
        onCleanup(() => window.removeEventListener('message', listener))

        xWind.location.href = prepared.authUrl.href
        xWind.focus?.()
    })
}

/**
 * Tauri: the login runs in the system browser, and sionyw redirects back to the app through the
 * risuailocal:// deep link (the scheme the app registers). There is no window.opener there.
 */
function loginToSionywTauriVersion(): Promise<SionywLoginResult> {
    // A new login cancels the previous one
    activeLogin?.cancel()

    return runLoginAttempt(async ({ finish, isSettled, onCleanup }) => {
        let exchanging = false

        const prepared = await prepareLogin(SIONYW_TAURI_REDIRECT_URI, undefined, isSettled)
        if(!prepared || isSettled()){
            return
        }

        const handleUrl = (raw: string) => {
            if(isSettled() || exchanging){
                return
            }
            let url: URL
            try {
                url = new URL(raw)
            } catch (error) {
                return
            }
            if(!isTauriCallbackUrl(url)){
                return
            }
            const response = readAuthResponse(Object.fromEntries(url.searchParams), prepared.state)
            switch(response.kind){
                case 'ignore':
                    return
                case 'legacy':
                    finish('legacy')
                    return
                case 'error':
                    finish(false, response.message)
                    return
            }
            exchanging = true
            completeLogin(prepared, response.code, response.iss, isSettled).then((ok) => {
                if(ok){
                    finish(true)
                }
            }).catch((error) => {
                finish(false, loginErrorMessage(error))
            })
        }

        const unlisten = await onOpenUrl((urls) => {
            for(const url of urls){
                handleUrl(url)
            }
        })
        onCleanup(unlisten)
        if(isSettled()){
            return
        }

        await openURL(prepared.authUrl.href)
        if(isSettled()){
            return
        }
        showBrowserWait(() => finish(false), onCleanup)
    })
}

const BROWSER_WAIT_MESSAGE = "Complete the Sionyw login in your browser."

/**
 * Tauri can't see the browser tab, so the user gets a Cancel button while the login waits.
 * The message is removed when the login settles.
 */
function showBrowserWait(cancel: () => void, onCleanup: (fn: () => void) => void){
    alertSelect(['Cancel'], BROWSER_WAIT_MESSAGE).then((selected) => {
        if(selected === '0'){
            cancel()
        }
    })
    onCleanup(() => {
        const current = get(alertStore)
        if(current.type === 'select' && current.msg.startsWith(`__DISPLAY__${BROWSER_WAIT_MESSAGE}||`)){
            alertStore.set({ type: 'none', msg: '' })
        }
    })
}

function isTauriCallbackUrl(url: URL){
    const expected = new URL(SIONYW_TAURI_REDIRECT_URI)
    // some platforms add a trailing slash to deep link paths
    const path = url.pathname.replace(/\/$/, '')
    return url.protocol === expected.protocol && url.host === expected.host && path === expected.pathname
}

export async function testSionywLogin(){
    const s = await fetchProtectedResource('/hub/account/load', {
        method: "GET"
    })

    // status only: the body can hold account data
    console.log('Sionyw test login:', s.status)
}
