import { get } from 'svelte/store'
import { DBState, selectedCharID } from '../stores.svelte'
import { parseKeyValue, parseToggleSyntax } from '../util'
import { getCurrentCharacter, getCurrentChat } from '../storage/database.svelte'
import { getModuleToggles } from '../process/modules'

let cachedToggleSource = ''
let cachedToggleDefaults = new Map<string, string>()

function getToggleDefaults(): Map<string, string> {
    const db = DBState.db
    if(!db){
        return cachedToggleDefaults
    }
    const char = db.characters?.[get(selectedCharID)]
    const source =
        (db.customPromptTemplateToggle ?? '') + '\n' +
        getModuleToggles() + '\n' +
        (char && char.type !== 'group' ? (char.customModuleToggle ?? '') : '')
    if(source !== cachedToggleSource){
        cachedToggleSource = source
        const next = new Map<string, string>()
        for(const toggle of parseToggleSyntax(source)){
            if(toggle.type === undefined || toggle.type === 'select'){
                next.set('toggle_' + toggle.key, '0')
            } else if(toggle.type === 'text' || toggle.type === 'textarea'){
                next.set('toggle_' + toggle.key, '')
            }
        }
        cachedToggleDefaults = next
    }
    return cachedToggleDefaults
}

export function getChatVar(key:string): string {
    const selectedChar = get(selectedCharID)
    const char = DBState.db.characters[selectedChar]
    if(!char){
        return 'null'
    }
    const chat = char.chats[char.chatPage]
    chat.scriptstate ??= {}
    const state = (chat.scriptstate['$' + key])
    if(state === undefined || state === null){
        const defaultVariables = parseKeyValue(char.defaultVariables).concat(parseKeyValue(DBState.db.templateDefaultVariables))
        const findResult = defaultVariables.find((f) => {
            return f[0] === key
        })
        if(findResult){
            return findResult[1]
        }
        return 'null'
    }
    return state.toString()
}

export function setChatVar(key:string, value:string): boolean {
    const selectedChar = get(selectedCharID)
    const chat = DBState.db.characters[selectedChar].chats[DBState.db.characters[selectedChar].chatPage]
    chat.scriptstate ??= {}

    const stateKey = '$' + key
    if(chat.scriptstate[stateKey] === value){
        return false
    }

    chat.scriptstate[stateKey] = value
    return true
}

export function getGLChatVar(key:string): string {
    console.log('getGLChatVar', key)
    const chat = getCurrentChat()
    return chat?.GLGlobalVariables?.[key]
}

export function setGLChatVar(key:string, value:string) {
    console.log('setGLChatVar', key, value)
    const chat = getCurrentChat()
    if(chat){
        console.log('setGLChatVar', key, value, chat.GLGlobalVariables)
        chat.GLGlobalVariables ??= {}
        chat.GLGlobalVariables[key] = value
    }
}

export function getGlobalChatVar(key:string): string {
    const vt = getGLChatVar(key)
    if(vt !== 'null' && vt){
        return vt
    }
    const val = DBState.db.globalChatVariables[key]
    if(val !== undefined && val !== null){
        return val
    }
    if(key.startsWith('toggle_')){
        const def = getToggleDefaults().get(key)
        if(def !== undefined){
            return def
        }
    }
    return 'null'
}

export function setGlobalChatVar(key:string, value:string) {
    if(getCurrentChat()?.useLocallySetGlobalVariables){
        setGLChatVar(key, value)
        return
    }
    else if(getGLChatVar(key) !== undefined){
        delete getCurrentChat().GLGlobalVariables[key]
    }
    DBState.db.globalChatVariables[key] = value
}

export function isLocallyHandledGlobalChatVar(key:string): boolean {
    return !!getGLChatVar(key)
}

export function removeLocallyHandledGlobalChatVar(key:string): boolean {
    if(getGLChatVar(key) !== undefined){
        delete getCurrentChat().GLGlobalVariables[key]
        return true
    }
    return false
}