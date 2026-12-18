import { untrack } from "svelte"
import type { Readable } from "svelte/store"
import type { toSaveType } from "./risuSave"

/**
 * Registers the effects that mark the root settings and the selected character dirty for saveDb.
 * Must be called inside an effect root.
 *
 * The parts are tracked by separate effects, so that a streaming update of the current chat
 * only re-runs the current chat effect (d):
 * (a) root-level keys
 * (b) the selected character, except its chats (and reloadKeys, which is bumped on every streaming chunk)
 * (c) the chats array of the selected character and every chat except the current one: marks all chats dirty
 * (d) the current chat and reloadKeys: marks only the current chat dirty
 * Every effect marks the selected character dirty and calls onChange, as the single effect did before.
 * When the selection changes to no character, (b) still calls onChange (only (b), so a deselect
 * schedules one save, not three), as the single effect did: deleting a non-selected character ends
 * by deselecting, and the full-encoder-reload flag it sets is only picked up by a save.
 */
/**
 * Own string keys of a $state proxy. Unlike for...in / Object.keys, this does not read the value
 * signal of every key (the proxy's getOwnPropertyDescriptor trap does), so only key additions and
 * removals are tracked.
 */
function ownKeys(obj: any): string[] {
    if (!obj || typeof obj !== 'object') {
        return []
    }
    return Reflect.ownKeys(obj).filter((key): key is string => typeof key === 'string')
}

export function registerSaveChangeTracking(arg: {
    tracker: toSaveType
    getDb: () => any
    getSelectedIndex: () => number
    onChange: () => void
}) {
    const { tracker, getDb, getSelectedIndex, onChange } = arg
    tracker.allChats ??= []

    function markCharacterDirty(chaId: string) {
        if (tracker.character[0] !== chaId) {
            tracker.character.unshift(chaId)
        }
    }
    function markChatDirty(chaId: string, chatId: string) {
        if (tracker.chat[0]?.[0] !== chaId || tracker.chat[0]?.[1] !== chatId) {
            tracker.chat.unshift([chaId, chatId])
        }
    }
    function markAllChatsDirty(chaId: string) {
        if (!tracker.allChats.includes(chaId)) {
            tracker.allChats.push(chaId)
        }
    }

    // (a) root-level keys
    $effect(() => {
        const db = getDb()
        for (const key of ownKeys(db)) {
            if (
                key !== 'characters' && key !== 'botPresets' && key !== 'modules' &&
                key !== 'loadouts' && key !== 'plugins' && key !== 'pluginCustomStorage'
            ) {
                $state.snapshot(db[key])
            }
        }
        untrack(() => {
            const character = getDb()?.characters?.[getSelectedIndex()]
            if (character) {
                markCharacterDirty(character.chaId)
            }
        })
        onChange()
    })
    // (b) selected character, everything except its chats and reloadKeys
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            // Nothing to mark dirty, but the selection changed to no character: still schedule a save
            onChange()
            return
        }
        for (const key of ownKeys(character)) {
            if (key !== 'chats' && key !== 'reloadKeys') {
                $state.snapshot(character[key])
            }
        }
        untrack(() => {
            markCharacterDirty(character.chaId)
        })
        onChange()
    })
    // (c) the chats array of the selected character and every chat except the current one
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            return
        }
        const chats = character.chats
        const chatPage = character.chatPage
        if (Array.isArray(chats)) {
            const length = chats.length
            for (let i = 0; i < length; i++) {
                if (i !== chatPage) {
                    $state.snapshot(chats[i])
                }
            }
        }
        else {
            $state.snapshot(chats)
        }
        untrack(() => {
            markCharacterDirty(character.chaId)
            markAllChatsDirty(character.chaId)
        })
        onChange()
    })
    // (d) the current chat
    $effect(() => {
        const character = getDb()?.characters?.[getSelectedIndex()]
        if (!character) {
            return
        }
        character.reloadKeys
        const currentChat = character.chats?.[character.chatPage]
        $state.snapshot(currentChat)
        untrack(() => {
            markCharacterDirty(character.chaId)
            if (currentChat) {
                markChatDirty(character.chaId, currentChat.id)
            }
        })
        onChange()
    })
}

const SAVE_DEBOUNCE_MS = 500
/** Shortest time between two revivals, so an error that repeats does not keep forcing full saves. */
const REVIVE_INTERVAL_MS = 10000
/** Short wait before a revival, so a burst of errors is handled once, after the last flush settles. */
const REVIVE_DELAY_MS = 1000

/**
 * Owns the effects that report database changes to saveDb, so they can be stopped and recreated.
 *
 * When any effect in the app throws while Svelte flushes its queue, the effects that were still
 * waiting in that flush stay marked dirty, and their own dependencies no longer schedule them.
 * This is usually the current chat effect, so new messages stop reaching the save loop until some
 * other tracked change happens to run the effect root again. Effects created afterwards are not
 * affected, so `revive` recreates them.
 */
export function createSaveTracking(arg: {
    tracker: toSaveType
    getDb: () => any
    selectedCharID: Readable<number>
    /** Called once the changes settle, to wake the save loop. */
    onChange: () => void
    /** Called after `revive` recreated the effects, before they run again. */
    onRevive: () => void
}) {
    const { tracker, getDb, selectedCharID, onChange, onRevive } = arg
    let stopCurrent: (() => void) | null = null
    let reviveTimer: ReturnType<typeof setTimeout> | null = null
    let lastRevive = -Infinity

    function start() {
        stopCurrent?.()

        let saveTimeout: ReturnType<typeof setTimeout> | null = null
        function changed() {
            if (saveTimeout) {
                clearTimeout(saveTimeout)
            }
            saveTimeout = setTimeout(onChange, SAVE_DEBOUNCE_MS)
        }

        let unsubscribe: (() => void) | null = null
        const destroyRoot = $effect.root(() => {
            let selIdState = $state(0)
            unsubscribe = selectedCharID.subscribe((v) => {
                selIdState = v
            })

            $effect(() => {
                const db = getDb()
                db.botPresetsId
                db.botPresets.length
                tracker.botPreset = true
                changed()
            })
            $effect(() => {
                $state.snapshot(getDb().modules)
                tracker.modules = true
                changed()
            })
            $effect(() => {
                $state.snapshot(getDb().loadouts)
                tracker.loadouts = true
                changed()
            })
            $effect(() => {
                $state.snapshot(getDb().plugins)
                tracker.plugins = true
                changed()
            })
            $effect(() => {
                $state.snapshot(getDb().pluginCustomStorage)
                tracker.pluginCustomStorage = true
                changed()
            })

            registerSaveChangeTracking({
                tracker,
                getDb,
                getSelectedIndex: () => selIdState,
                onChange: changed
            })
        })

        stopCurrent = () => {
            unsubscribe?.()
            destroyRoot()
        }
    }

    function stop() {
        if (reviveTimer) {
            clearTimeout(reviveTimer)
            reviveTimer = null
        }
        stopCurrent?.()
        stopCurrent = null
    }

    /**
     * Recreates the effects after an uncaught error, in case that error stalled them.
     * Changes made while they were stalled were not recorded, so `onRevive` should make
     * the next save cover everything.
     */
    function revive() {
        if (reviveTimer || !stopCurrent) {
            return
        }
        const wait = Math.max(REVIVE_DELAY_MS, lastRevive + REVIVE_INTERVAL_MS - Date.now())
        reviveTimer = setTimeout(() => {
            reviveTimer = null
            if (!stopCurrent) {
                return
            }
            lastRevive = Date.now()
            start()
            onRevive()
        }, wait)
    }

    return { start, stop, revive }
}

export type SaveTracking = ReturnType<typeof createSaveTracking>
