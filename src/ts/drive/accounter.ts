import { hubURL } from "../characterCards"
import { getDatabase, setDatabase } from "../storage/database.svelte"
import { alertConfirm, alertError, alertMd, alertNormal, alertSelect, alertWait } from "../alert"
import { AppendableBuffer } from "../globalApi.svelte"
import { decodeRisuSave } from "../storage/risuSave"
import { saveKV } from "../storage/saveKV"
import { language } from "src/lang"
import { fetchProtectedResource, isSionywActive } from "../sionyw"
import { requestSionywRelogin } from "../storage/accountStorage"

export function risuLogin() {
    const win = window.open(hubURL + '/hub/login')
    window.addEventListener("message", (ev) => {
        if(ev.source !== win.window){
            return
        }
        console.log(ev)
        const data = JSON.parse(ev.data)
        console.log(data)
        win.close()
    })
}

export async function saveRisuAccountData() {
    const db = getDatabase()
    if(!db.account){
        alertError("Not logged in error")
        return
    }
    // /hub/account/save accepts legacy tokens only
    if(isSionywActive()){
        return
    }
    const s = await fetch(hubURL + '/hub/account/save', {
        method: "POST",
        body: JSON.stringify({
            token: db.account.token,
            save: db.account.data
        })
    })
    if(s.status !== 200){
        alertError(await s.text())
        return
    }
}

export async function loadRisuAccountData() {
    return loadRisuAccountDataInner(true)
}

async function loadRisuAccountDataInner(allowRelogin:boolean) {
    let db = getDatabase()
    if(!db.account && !isSionywActive()){
        alertError("Not logged in error")
        return
    }
    const s = await fetchProtectedResource('/hub/account/load', {
        method: "POST",
    })
    if(s.status === 403 && s.headers.get('x-risu-status') === 'moved' && allowRelogin){
        // the legacy account moved to sionyw: one login attempt, then load once more
        const outcome = await requestSionywRelogin("Your account has moved to Sionyw. Log in with Sionyw?")
        if(outcome.result === 'legacy' && outcome.legacyAccount){
            try {
                const account = JSON.parse(outcome.legacyAccount)
                db = getDatabase()
                db.account = {
                    id: account.id,
                    token: account.token,
                    data: account.data,
                }
            } catch (error) {}
        }
        if(outcome.result === true || outcome.result === 'legacy'){
            await loadRisuAccountDataInner(false)
        }
        return
    }
    if(s.status !== 200){
        alertError(await s.text())
        return
    }
    const json = await s.json()
    if(isSionywActive()){
        // for a sionyw login the server answers { vaild, id }; the legacy Drive data is not used
        if(json?.id !== undefined && json?.id !== null){
            db.account ??= { token: '', id: '', data: {}, sionyw: true }
            db.account.id = String(json.id)
        }
        return
    }
    db.account.data = json
}

export async function loadRisuAccountBackup() {
    const db = getDatabase()
    if(!db.account && !isSionywActive()){
        alertError("Not logged in error")
        return
    }
    const s = await fetchProtectedResource('/hub/backup/list', {
        method: "GET",
    })
    if(s.status !== 200){
        alertMd(await s.text())
        return
    }
    const backups = await s.json() as string[]
    if(!backups.length){
        alertError("No backups found")
        return
    }
    const backupIdStr = await alertSelect([...backups.map((v) => {
        const int = parseInt(v)

        if(!isNaN(int)){
            const intl = new Intl.DateTimeFormat([
                navigator.language,
                'en-US'
            ], {
                dateStyle: 'short',
                timeStyle: 'short'
            }).format(new Date(int))
            return intl
        }

        return v
    }), "Cancel"])
    const backupIdNum = parseInt(backupIdStr)
    if(backupIdNum === backups.length){
        return
    }
    if(isNaN(backupIdNum)){
        alertError("Invalid backup id")
        return
    }
    if(!await alertConfirm(language.backupLoadConfirm)){
        return
    }
    if(!await alertConfirm(language.backupLoadConfirm2)){
        return
    }

    const backupId = backups[backupIdNum]

    const backup = await fetchProtectedResource('/hub/backup/get', {
        method: "GET",
        headers: {
            'x-risu-key': backupId
        }
    })

    if(backup.status !== 200){
        alertError(await backup.text())
        return
    }
    else{
        const buf = new AppendableBuffer()
        const reader = backup.body.getReader()

        while(true){
            const {done, value} = await reader.read()
            if(done){
                break
            }
            alertWait("Downloading backup: " + buf.buffer.byteLength)
            buf.append(value)
        }

        alertWait("Loading backup")

        const decoded = await decodeRisuSave(buf.buffer)
        setDatabase(decoded.database)
        saveKV.load(decoded.kv)
    
        alertNormal('Loaded backup')
    }

}