import { writable } from "svelte/store"
import { getDatabase } from "./database.svelte"
import localforage from "localforage"
import { alertConfirm, alertLogin, alertNormalWait, alertStore } from "../alert"
import { forageStorage, getUncleanables, getUncleanablesSync } from "../globalApi.svelte"
import { encodeRisuSave } from "./risuSave"
import { saveKV } from "./saveKV"
import { v4 } from "uuid"
import { language } from "src/lang"
import { sleep } from "../util"
import { clearSionywCredentials, fetchProtectedResource, isSionywActive, loginToSionyw, type SionywLoginResult } from "../sionyw"

export const AccountWarning = writable('')
let risuSession = ''
const cachedForage = localforage.createInstance({name: "risuaiAccountCached"})

let seenWarnings:string[] = []

const SIONYW_LOGIN_REQUIRED = "Sionyw login required. Log in again to use account storage."

export interface SionywReloginOutcome {
    result: SionywLoginResult
    /** for 'legacy': the finished legacy login, as alertLogin() returns it (the account as JSON) */
    legacyAccount?: string
}

let sionywRelogin:Promise<SionywReloginOutcome>|null = null

/**
 * Asks the user to log in with sionyw (again); parallel callers share one prompt.
 * If the user picks the legacy login on the sionyw page, the legacy login runs inside the same shared
 * attempt, so a 403 arriving meanwhile joins it instead of opening another prompt over the login.
 * The legacy login then replaces the current account (and a sionyw login).
 */
export function requestSionywRelogin(message:string):Promise<SionywReloginOutcome> {
    if(!sionywRelogin){
        const promise = (async ():Promise<SionywReloginOutcome> => {
            const confirmed = await alertConfirm(message)
            if(!confirmed){
                return { result: false }
            }
            const result = await loginToSionyw()
            if(result === 'legacy'){
                const legacyAccount = await alertLogin()
                if(isSionywActive()){
                    await clearSionywCredentials()
                }
                const db = getDatabase()
                if(db){
                    db.account = undefined
                }
                // possibly another account: its own session number is needed
                risuSession = ''
                return { result, legacyAccount }
            }
            if(result === true){
                risuSession = ''
            }
            return { result }
        })().finally(() => {
            if(sionywRelogin === promise){
                sionywRelogin = null
            }
        })
        sionywRelogin = promise
    }
    return sionywRelogin
}

interface ReauthState {
    sionywTried: boolean
}


export class AccountStorage{
    auth:string
    usingSync:boolean

    async setItem(key:string, value:Uint8Array) {
        this.checkAuth()
        let da:Response
        const reauth:ReauthState = { sionywTried: false }

        let daText:string|undefined = undefined
        const getDaText = async () => {
            if(daText === undefined){
                daText = await da.text()
            }
            return daText
        }


        while((!da) || da.status === 403){

            const saveDate = Date.now().toFixed(0)

            if(risuSession === ''){
                da = await fetchProtectedResource('/api/account/getsessionnumber', {
                    method: "GET"
                })

                if(da.status === 403){
                    await this.reauthenticate(reauth, da)
                    continue
                }

                const json = await da.json()
                risuSession = `${json.sessionNumber}`
            }

            da = await fetchProtectedResource('/api/account/write', {
                method: "POST",
                body: value as any,
                headers: {
                    'content-type': 'application/octet-stream',
                    'x-risu-key': key,
                    'X-Format': 'nocheck',
                    'x-risu-session': risuSession,
                    'x-risu-save-date': saveDate
                }
            })
            if(key === 'database/database.bin'){
                cachedForage.setItem(key, value).then(() => {
                    cachedForage.setItem(key + '__date', saveDate)
                })
            }

            if(da.headers.get('Content-Type') === 'application/json'){
                const json = JSON.parse(await getDaText())
                if(json?.warning){
                    if(!seenWarnings.includes(json.warning)){
                        seenWarnings.push(json.warning)
                        AccountWarning.set(json.warning)
                    }
                }
                if(json?.reloadSession){
                    alertNormalWait(language.activeTabChange).then(() => {
                        location.reload()
                    })
                    await sleep(100000000) // wait forever
                    return
                }
            }

            if(da.status === 304){
                return key
            }
            if(da.status === 403){
                if(da.headers.get('x-risu-status') === 'warn'){
                    return
                }
                await this.reauthenticate(reauth, da)
            }
        }
        if(da.status < 200 || da.status >= 300){
            throw await getDaText()
        }
        if(key.startsWith('assets/')){
            await localforage.setItem(key, new Uint8Array(value).buffer)
        }
        return await getDaText()
    }
    async getItem(key:string, callback?:(status:number) => void):Promise<Buffer> {
        this.checkAuth()
        if(key.startsWith('assets/')){
            const k:ArrayBuffer = await localforage.getItem(key)
            if(k){
                return Buffer.from(k)
            }
        }
        let da:Response
        const reauth:ReauthState = { sionywTried: false }
        const saveDate = await cachedForage.getItem(key + '__date') as number|undefined
        const perf = performance.now()
        while((!da) || da.status === 403){
            da = await fetchProtectedResource('/api/account/read/' + Buffer.from(key ,'utf-8').toString('hex') + 
                (key.includes('database') ? ('|' + v4()) : ''), {
                method: "GET",
                headers: {
                    'x-risu-key': key,
                    'x-risu-save-date': (saveDate || 0).toString()
                }
            })
            if(da.status === 403){
                await this.reauthenticate(reauth, da)
            }
        }
        if(da.status === 303){
            const data = await da.json()
            if(data.match){
                const c = Buffer.from(await cachedForage.getItem(key))
                return c
            }
            else{
                return null
            }
        }

        if(da.status < 200 || da.status >= 300){
            throw await da.text()
        }
        if(da.status === 204){
            return null
        }
        if(key.startsWith('assets/')){
            const ab = await da.arrayBuffer()
            await localforage.setItem(key, ab)
            return Buffer.from(ab)
        }
        if(!callback){
            const ab = await da.arrayBuffer()
            return Buffer.from(ab)
        }
        const size = parseInt(da.headers.get('x-body-size'))
        const appendable = new Uint8Array(size)
        const reader = da.body.getReader()

        let i = 0
        while(true){
            const {done, value} = await reader.read()
            if(done){
                break
            }
            appendable.set(value, i)
            i += value.length
            callback(i/size)
        }

        return Buffer.from(appendable)
    }
    keys():string[]{
        let db = getDatabase()
        return getUncleanablesSync(db, 'pure')
    }
    removeItem(key:string){
        throw "Error: You cannot remove data in account. report this to dev if you found this."
    }

    /**
     * Logs in again after a 403. Legacy logins use the legacy login popup as before,
     * unless the server marks the 403 with x-risu-status: moved, which sends the user to the sionyw login.
     * A sionyw login gets one attempt per call; if it fails, this throws instead of looping.
     */
    private async reauthenticate(state:ReauthState, res?:Response){
        const moved = res?.headers.get('x-risu-status') === 'moved'
        if(moved || isSionywActive()){
            if(state.sionywTried){
                throw SIONYW_LOGIN_REQUIRED
            }
            state.sionywTried = true
            const message = moved && !isSionywActive()
                ? "Your account has moved to Sionyw. Log in with Sionyw?"
                : "Your Sionyw login has expired. Log in again?"
            const outcome = await requestSionywRelogin(message)
            if(outcome.result === 'legacy'){
                localStorage.setItem("fallbackRisuToken", outcome.legacyAccount)
                this.checkAuth()
                return
            }
            if(outcome.result !== true){
                throw SIONYW_LOGIN_REQUIRED
            }
            return
        }
        localStorage.setItem("fallbackRisuToken",await alertLogin())
        this.checkAuth()
    }

    private checkAuth(){
        const db = getDatabase()
        this.auth = db?.account?.token
        // A sionyw login must never be replaced by an old legacy fallback token
        if(isSionywActive()){
            return
        }
        if(!this.auth){
            try {
                const fallback = JSON.parse(localStorage.getItem("fallbackRisuToken"))
                if(fallback && typeof fallback === 'object' && db){
                    db.account = fallback
                    this.auth = db.account.token
                    db.account.useSync = true
                }
            } catch (error) {}
        }
    }


    listItem = this.keys
}

export async function unMigrationAccount() {
    const sionywWasActive = isSionywActive()
    const keys = await forageStorage.keys()
    let db = getDatabase()
    let i = 0;
    const MigrationStorage = localforage.createInstance({name: "risuai"})
    
    for(const key of keys){
        alertStore.set({
            type: "wait",
            msg: `Migrating your data...(${i}/${keys.length})`
        })
        await MigrationStorage.setItem(key,await forageStorage.getItem(key))
        i += 1
    }

    db.account = null
    await MigrationStorage.setItem('database/database.bin', await encodeRisuSave(db, { kv: saveKV }))
    // The downloads above need the sionyw login; remove it only now
    if(sionywWasActive){
        await clearSionywCredentials()
    }

    alertStore.set({
        type: "none",
        msg: ""
    })

    localStorage.setItem('dosync', 'avoid')
    localStorage.removeItem('accountst')
    localStorage.removeItem('fallbackRisuToken')
    location.reload()
}