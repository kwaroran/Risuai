import { get } from "svelte/store"
import { language } from "src/lang"
import { alertConfirm } from "./alert"
import { isTauri, isWeb } from "./platform"
import { alertStore, DBState, loadedStore } from "./stores.svelte"

const GUARD_KEY = 'risuLeaveGuard'

// Set once the user confirms leaving, so the navigation that follows is not asked about again.
let leaving = false
let asking = false

function guardEnabled(){
    return !isTauri && get(loadedStore) && !!DBState.db?.confirmOnLeave
}

function onGuardEntry(){
    return !!history.state?.[GUARD_KEY]
}

// The back button pops this extra entry first, which fires popstate instead of leaving the page.
function pushGuard(){
    if(onGuardEntry()){
        return
    }
    history.pushState({ [GUARD_KEY]: true }, '')
}

// Chrome skips entries pushed without a user gesture when going back,
// so the guard is only pushed while handling user input.
function onUserInput(){
    // Taps on the confirm dialog itself are handled in onPopState
    if(asking){
        return
    }
    leaving = false
    if(guardEnabled()){
        pushGuard()
    }
}

async function onPopState(e:PopStateEvent){
    if(leaving || asking || !guardEnabled() || e.state?.[GUARD_KEY]){
        return
    }
    if(get(alertStore).type !== 'none'){
        // Another alert is open, so asking would replace it. Stay on the page instead.
        pushGuard()
        return
    }

    asking = true
    const leave = await alertConfirm(language.confirmLeavePage)
    asking = false

    if(leave){
        leaving = true
        history.back()
    }
    else{
        // Pushed right after the button click, so Chrome does not skip it.
        pushGuard()
    }
}

function onBeforeUnload(e:BeforeUnloadEvent){
    if(leaving){
        return
    }
    if(!isWeb && !guardEnabled()){
        return
    }
    e.preventDefault()
    //legacy browser
    e.returnValue = true
}

export function initLeaveGuard(){
    window.addEventListener('beforeunload', onBeforeUnload)
    if(isTauri){
        return
    }
    window.addEventListener('popstate', onPopState)
    window.addEventListener('pointerdown', onUserInput, { capture: true, passive: true })
    window.addEventListener('keydown', onUserInput, { capture: true, passive: true })
}
