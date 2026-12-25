import { language } from "src/lang"
import { alertClear, alertConfirm, alertError, alertModuleSelect, alertNormal, alertStore, alertWait } from "../alert"
import { getCurrentCharacter, getCurrentChat, getDatabase, setCurrentCharacter, setDatabase, type customscript, type loreBook, type triggerscript } from "../storage/database.svelte"
import { AppendableBuffer, downloadFile, forageStorage, LocalWriter, readImage, saveAsset, VirtualWriter } from "../globalApi.svelte"
import { checkPersonaBinded, selectFileByDom, sleep } from "../util"
import { v4 } from "uuid"
import { convertExternalLorebook } from "./lorebook.svelte"
import { compressImage } from '../media'
import { decodeRPack, encodeRPack } from "../rpack/rpack_js"
import { DBState, HideIconStore, moduleBackgroundEmbedding, ReloadGUIPointer } from "../stores.svelte"
import {get} from "svelte/store"
import { convertCharacterToModule, convertModuleToCharacter } from "../interchangeability"
import { exportCharacterCard, importCharacterProcess } from "../characterCards"

export interface MCPModule{
    url: string
}

export interface RisuModule{
    name: string
    description: string
    lorebook?: loreBook[]
    regex?: customscript[]
    cjs?: string
    trigger?: triggerscript[]
    id: string
    lowLevelAccess?: boolean
    hideIcon?: boolean
    backgroundEmbedding?:string
    assets?:[string,string,string][]
    namespace?:string
    customModuleToggle?:string
    mcp?:MCPModule
    icon?:string
}

export async function exportModule(module:RisuModule, arg:{
    alertEnd?:boolean
} = {}){
    const alertEnd = arg.alertEnd ?? true

    const char = convertModuleToCharacter(module)
    if(!char.image){
        const res = await fetch('/none.webp')
        const data = new Uint8Array(await res.arrayBuffer())
        char.image = await saveAsset(data)
        char.extentions ??= {}
        char.extentions['moduleNoneImage'] = true
    }
    const writer = new LocalWriter()
    await writer.init(module.name + '.module', ['charx'])
    await exportCharacterCard(char, 'charx', {
        spec: 'v3',
        writer
    })
    if(alertEnd){
        alertNormal(language.successExport)
    }
}

export async function exportModuleLegacy(module:RisuModule, arg:{
    alertEnd?:boolean
    saveData?:boolean
} = {}){
    const alertEnd = arg.alertEnd ?? true
    const saveData = arg.saveData ?? true
    const apb = new AppendableBuffer()
    const writeLength = (len:number) => {
        const lenbuf = Buffer.alloc(4)
        lenbuf.writeUInt32LE(len, 0)
        apb.append(lenbuf)
    }
    const writeByte = (byte:number) => {
        //byte is 0-255
        const buf = Buffer.alloc(1)
        buf.writeUInt8(byte, 0)
        apb.append(buf)
    }

    const assets = module.assets ?? []
    module = safeStructuredClone(module)
    module.assets ??= []
    module.assets = module.assets.map((asset) => {
        return [asset[0], '', asset[2]] as [string,string,string]
    })

    const mainbuf = await encodeRPack(Buffer.from(JSON.stringify({
        module: module,
        type: 'risuModule'
    }, null, 2), 'utf-8'))

    writeByte(111) //magic number
    writeByte(0) //version
    writeLength(mainbuf.length)
    apb.append(mainbuf)

    for(let i=0;i<assets.length;i++){
        const asset = assets[i]
        writeByte(1) //mark as asset
        alertStore.set({
            type: 'wait',
            msg: `Loading... (Adding Assets ${i} / ${assets.length})`
        })
        let rData = await readImage(asset[1])
        if(!rData){
            rData = new Uint8Array(0) //blank buffer
        }
        let encoded = await encodeRPack(Buffer.from(await compressImage(rData)))
        writeLength(encoded.length)
        apb.append(encoded)
    }

    writeByte(0) //end of file

    if(saveData){
        await downloadFile(module.name + '.risum', apb.buffer)
    }
    if(alertEnd){
        alertNormal(language.successExport)
    }

    return apb.buffer
}

export async function readModule(source:Buffer|File, arg:{
    confirmLowLevelAccess?:boolean
    silentError?:boolean
    lowLevelAccessConfirmPrefix?:string
} = {}):Promise<RisuModule> {
    const confirmLowLevelAccess = arg.confirmLowLevelAccess ?? true
    const silentError = arg.silentError ?? false
    const reportInvalidModule = () => {
        if(!silentError){
            alertError(language.errors.noData)
        }
    }
    const readChunkBytes = 4 * 1024 * 1024
    let pos = 0
    let chunk:Uint8Array = source instanceof File ? new Uint8Array(0) : source
    let chunkStart = 0

    const readData = async (len:number) => {
        if(source instanceof File && pos + len > chunkStart + chunk.length){
            chunk = new Uint8Array(await source.slice(pos, pos + Math.max(len, readChunkBytes)).arrayBuffer())
            chunkStart = pos
        }
        const data = chunk.subarray(pos - chunkStart, pos - chunkStart + len)
        if(data.length < len){
            throw new RangeError("Unexpected end of module data")
        }
        pos += len
        return data
    }
    const readByte = async () => {
        return (await readData(1))[0]
    }
    const readLength = async () => {
        const data = await readData(4)
        return new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true)
    }

    if(await readByte() !== 111){
        console.error("Invalid magic number")
        reportInvalidModule()
        return
    }
    if(await readByte() !== 0){ //Version check
        console.error("Invalid version")
        reportInvalidModule()
        return
    }

    const mainLen = await readLength()
    const mainData = await readData(mainLen)
    const main:{
        type:'risuModule'
        module:RisuModule
    } = JSON.parse(Buffer.from(await decodeRPack(mainData)).toString())

    if(main.type !== 'risuModule'){
        console.error("Invalid module type")
        reportInvalidModule()
        return
    }

    let module = main.module

    const maxConcurrentAssetSaves = 10
    const retryDelayMs = 5000
    const maxRetries = 3
    const totalAssets = module.assets?.length ?? 0
    let completed = 0

    type AssetTask = {
        index: number
        offset: number
        length: number
        data?: Uint8Array
    }

    const readAssetData = async (task: AssetTask) => {
        if (source instanceof File) {
            return new Uint8Array(await source.slice(task.offset, task.offset + task.length).arrayBuffer())
        }
        return source.subarray(task.offset, task.offset + task.length)
    }

    const runAssetTasks = async (tasks: AsyncIterable<AssetTask> | AssetTask[]) => {
        const inFlight = new Set<Promise<void>>()
        const failed: AssetTask[] = []
        const runTask = (task: AssetTask) => {
            const promise = (async () => {
                try {
                    const decoded = await decodeRPack(task.data ?? await readAssetData(task))
                    if (!module.assets?.[task.index]) {
                        throw new Error(`Missing asset metadata for index ${task.index}`)
                    }
                    module.assets[task.index][1] = await saveAsset(decoded)
                    completed += 1
                } catch (error) {
                    // Keep only the position, or the data pins its whole read chunk until the retry
                    failed.push({ index: task.index, offset: task.offset, length: task.length })
                } finally {
                    alertWait(`Loading... (Adding Assets ${completed} / ${totalAssets})`)
                }
            })()
            inFlight.add(promise)
            promise.finally(() => inFlight.delete(promise))
        }

        try {
            for await (const task of tasks) {
                while (inFlight.size >= maxConcurrentAssetSaves) {
                    await Promise.race(inFlight)
                }
                runTask(task)
            }
        } finally {
            await Promise.all(inFlight)
        }
        return failed
    }

    let invalidMark = false
    async function* readAssetTasks(): AsyncGenerator<AssetTask> {
        let index = 0
        while(true){
            const mark = await readByte()
            if(mark === 0){
                return
            }
            if(mark !== 1){
                invalidMark = true
                return
            }
            const length = await readLength()
            const offset = pos
            yield {
                index: index++,
                offset,
                length,
                data: await readData(length)
            }
        }
    }

    try {
        let failed = await runAssetTasks(readAssetTasks())
        let retryCount = 0
        while (failed.length > 0 && retryCount < maxRetries) {
            await sleep(retryDelayMs)
            retryCount += 1
            failed = await runAssetTasks(failed)
        }
        if (failed.length > 0) {
            throw new Error(`Failed to save ${failed.length} assets`)
        }
    } finally {
        alertClear()
    }

    if(invalidMark){
        reportInvalidModule()
        return
    }

    module.id = v4()
    delete module.mcp
    const confirmMsg = arg.lowLevelAccessConfirmPrefix
        ? `${arg.lowLevelAccessConfirmPrefix}\n\n${language.lowLevelAccessConfirm}`
        : language.lowLevelAccessConfirm
    if(confirmLowLevelAccess && module.lowLevelAccess && !(await alertConfirm(confirmMsg))){
        module.lowLevelAccess = false
    }
    return module
}

type ImportModuleResult = 'imported' | 'cancelled' | 'failed'

async function importSingleModuleFile(
    f: File,
    options: {
        silentError?: boolean
        lowLevelAccessConfirmPrefix?: string
    } = {}
): Promise<ImportModuleResult> {
    const lowerName = f.name.toLowerCase()
    if(lowerName.endsWith('.charx')){
        try {
            const char = await importCharacterProcess({
                name: lowerName,
                data: f,
                returnCharacter: true,
                lowLevelAccessConfirmPrefix: options.lowLevelAccessConfirmPrefix,
            })
            if((char as unknown) === false){
                return 'cancelled'
            }
            if(!char || typeof char === 'number'){
                return 'failed'
            }
            const module = convertCharacterToModule(char)
            DBState.db.modules.push(module)
            return 'imported'
        } catch (error) {
            console.error(error)
            return 'failed'
        }
    }
    if(lowerName.endsWith('.risum')){
        try {
            const module = await readModule(f, {
                silentError: options.silentError,
                lowLevelAccessConfirmPrefix: options.lowLevelAccessConfirmPrefix,
            })
            if(!module){
                return 'failed'
            }
            DBState.db.modules.push(module)
            return 'imported'
        } catch (error) {
            console.error(error)
            return 'failed'
        }
    }
    try {
        const importData = JSON.parse(await f.text())
        if(!importData || typeof importData !== 'object'){
            return 'failed'
        }
        if(importData.type === 'risuModule'){
            if(
                (!importData.name)
                || (!importData.id)
            ){
                return 'failed'
            }
            importData.id = v4()
            delete importData.mcp

            if(importData.lowLevelAccess){
                const confirmMsg = options.lowLevelAccessConfirmPrefix
                    ? `${options.lowLevelAccessConfirmPrefix}\n\n${language.lowLevelAccessConfirm}`
                    : language.lowLevelAccessConfirm
                const conf = await alertConfirm(confirmMsg)
                if(!conf){
                    return 'cancelled'
                }
            }
            DBState.db.modules.push(importData)
            return 'imported'
        }
        // importData.type === 'risu' in conflict with HypaV3 preset exports
        // difference: record vs. array
        if(importData.type === 'risu' && importData.data && Array.isArray(importData.data)){
            const lores:loreBook[] = importData.data
            const importedModule = {
                name: importData.name || 'Imported Lorebook',
                description: importData.description || 'Converted from risu lorebook',
                lorebook: lores,
                id: v4()
            }
            DBState.db.modules.push(importedModule)
            return 'imported'
        }
        if(importData.entries){
            const lores:loreBook[] = convertExternalLorebook(importData.entries)
            const importedModule = {
                name: importData.name || 'Imported Lorebook',
                description: importData.description || 'Converted from external lorebook',
                lorebook: lores,
                id: v4()
            }
            DBState.db.modules.push(importedModule)
            return 'imported'
        }
        if(importData.type === 'regex' && importData.data){
            const regexs:customscript[] = importData.data
            const importedModule = {
                name: importData.name || 'Imported Regex',
                description: importData.description || 'Converted from risu regex',
                regex: regexs,
                id: v4()
            }
            DBState.db.modules.push(importedModule)
            return 'imported'
        }
    } catch (error) {
        console.error(error)
    }

    return 'failed'
}

export async function importModule(){
    const files = await selectFileByDom(['json', 'lorebook', 'risum', 'charx'], 'multiple')
    if(!files || files.length === 0){
        return
    }

    const isMultiple = files.length > 1
    let importedCount = 0
    const failedFiles: string[] = []

    for(let i = 0; i < files.length; i++){
        const f = files[i]
        if(isMultiple){
            alertWait(`Importing... (${i + 1} / ${files.length})`)
        }
        const result = await importSingleModuleFile(f, {
            silentError: true,
            lowLevelAccessConfirmPrefix: isMultiple ? f.name : undefined,
        })
        if(result === 'imported'){
            importedCount += 1
        }
        else if(result === 'failed'){
            failedFiles.push(f.name)
        }
    }

    if(failedFiles.length > 0){
        if(!isMultiple){
            alertError(language.errors.noData)
        }
        else if(importedCount > 0){
            alertError(
                language.importModulesPartialFail
                    .replace('{0}', String(importedCount))
                    .replace('{1}', String(failedFiles.length))
                + '\n' + failedFiles.map((name) => `- ${name}`).join('\n')
            )
        }
        else{
            alertError(
                language.importModulesFail
                    .replace('{0}', String(failedFiles.length))
                + '\n' + failedFiles.map((name) => `- ${name}`).join('\n')
            )
        }
        return
    }

    if(importedCount > 0){
        alertNormal(language.successImport)
        return
    }

    alertClear()
}

function getModuleById(id:string){
    const db = getDatabase()
    for(let i=0;i<db.modules.length;i++){
        if(db.modules[i].id === id){
            return db.modules[i]
        }
    }

    if(id === '$embedded'){
        const persona = checkPersonaBinded()
        if(persona && persona.embeddedModule){
            return persona.embeddedModule
        }
    }
    return null
}

function getModuleByIds(ids:string[]){
    const db = getDatabase()
    const idSet = new Set(ids)
    const modules = db.modules.filter(m => 
        idSet.has(m.id) || (m.namespace && idSet.has(m.namespace))
    )
    return deduplicateModuleById(modules)
}

function deduplicateModuleById(modules:RisuModule[]){
    let ids:string[] = []
    let newModules:RisuModule[] = []
    for(let i=0;i<modules.length;i++){
        if(ids.includes(modules[i].id)){
            continue
        }
        ids.push(modules[i].id)
        newModules.push(modules[i])
    }
    return newModules
}

let lastModules = ''
let lastModuleData:RisuModule[] = []
export function getModules(){
    const currentChat = getCurrentChat()
    const character = getCurrentCharacter()
    const persona = checkPersonaBinded()
    const db = getDatabase()
    let ids = db.enabledModules ?? []
    if (currentChat){
        ids = ids.concat(currentChat.modules ?? [])
    }
    if(character && character.modules){
        ids = ids.concat(character.modules)
    }
    if(persona && persona.embeddedModule){
        ids = ids.concat([persona.embeddedModule?.id])
    }
    if(db.moduleIntergration){
        const intList = db.moduleIntergration.split(',').map((s) => s.trim())
        ids = ids.concat(intList)
    }
    const idsJoined = ids.join('-')
    if(lastModules === idsJoined){
        return lastModuleData
    }

    let modules:RisuModule[] = getModuleByIds(ids)
    lastModules = idsJoined
    lastModuleData = modules
    return modules

}


export function getModuleLorebooks() {
    const modules = getModules()
    let lorebooks: loreBook[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.lorebook) {
            lorebooks = lorebooks.concat(module.lorebook)
        }
    }
    return lorebooks
}

export function getModuleAssets() {
    const modules = getModules()
    let assets: [string,string,string][] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.assets) {
            assets = assets.concat(module.assets)
        }
    }
    return assets
}


export function getModuleTriggers() {
    const modules = getModules()
    let triggers: triggerscript[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.trigger) {
            triggers = triggers.concat(module.trigger.map((t) => {
                t.lowLevelAccess = module.lowLevelAccess
                return t
            }))
        }
    }
    return triggers
}

export function getModuleRegexScripts() {
    const modules = getModules()
    let customscripts: customscript[] = []
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.regex) {
            customscripts = customscripts.concat(module.regex)
        }
    }
    return customscripts
}

export function getModuleToggles() {
    const modules = getModules()
    let costomModuleToggles: string = ''
    for (const module of modules) {
        if(!module){
            continue
        }
        if (module.customModuleToggle) {
            costomModuleToggles += '\n' + module.customModuleToggle + '\n'
        }
    }
    return costomModuleToggles
}

export function getModuleMcps() {
    const modules = getModules()

    return modules.map((v) => v.mcp?.url).filter((v) => v)
}

export async function applyModule() {
    const sel = await alertModuleSelect()
    if (!sel) {
        return
    }

    const module = safeStructuredClone(getModuleById(sel))
    if (!module) {
        return
    }

    const currentChar = getCurrentCharacter()
    if (!currentChar) {
        return
    }
    if(currentChar.type === 'group'){
        return
    }

    if (module.lorebook) {
        for (const lore of module.lorebook) {
            currentChar.globalLore.push(lore)
        }
    }
    if (module.regex) {
        for (const regex of module.regex) {
            currentChar.customscript.push(regex)
        }
    }
    if (module.trigger) {
        for (const trigger of module.trigger) {
            currentChar.triggerscript.push(trigger)
        }
    }

    setCurrentCharacter(currentChar)

    alertNormal(language.successApplyModule)
}

let lastModuleIds:string = ''

export function moduleUpdate(){


    const m = getModules()

    const ids = m.map((m) => m.id).join('-')
    
    let moduleHideIcon = false
    let backgroundEmbedding = ''
    m.forEach((module) => {
        if(!module){
            return
        }

        if(module.hideIcon){
            moduleHideIcon = true
        }
        if(module.backgroundEmbedding){
            backgroundEmbedding += '\n' + module.backgroundEmbedding + '\n'
        }
    })

    if(backgroundEmbedding){
        moduleBackgroundEmbedding.set(backgroundEmbedding)
    }
    HideIconStore.set(getCurrentCharacter()?.hideChatIcon || moduleHideIcon)

    if(lastModuleIds !== ids){
        ReloadGUIPointer.set(get(ReloadGUIPointer) + 1)
        lastModuleIds = ids
    }
}

export function refreshModules(){
    lastModules = ''
    lastModuleData = []
}
