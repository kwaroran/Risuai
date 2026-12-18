import { flushSync } from 'svelte'
import { writable } from 'svelte/store'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import type { toSaveType } from './risuSave'
import { createSaveTracking, registerSaveChangeTracking, type SaveTracking } from './saveChangeTracking.svelte'

function makeChat(id: string, count: number): Record<string, any> {
    return {
        id,
        name: id,
        note: '',
        localLore: [],
        message: Array.from({ length: count }, (_, i) => ({ role: i % 2 ? 'char' : 'user', data: `${id} ${i}` })),
    }
}

function makeDb() {
    return {
        username: 'tester',
        theme: 'dark',
        botPresets: [],
        modules: [],
        loadouts: [],
        plugins: [],
        pluginCustomStorage: {},
        characters: [
            {
                chaId: 'cha-a',
                name: 'A',
                reloadKeys: 0,
                chatPage: 1,
                chats: [makeChat('a1', 3), makeChat('a2', 3), makeChat('a3', 3)],
            },
            {
                chaId: 'cha-b',
                name: 'B',
                reloadKeys: 0,
                chatPage: 0,
                chats: [makeChat('b1', 2)],
            },
        ],
    }
}

describe('registerSaveChangeTracking', () => {
    let state: { db: ReturnType<typeof makeDb>, selected: number }
    let tracker: toSaveType
    let runs = 0
    let cleanup: () => void

    function resetTracker() {
        tracker.character.length = 0
        tracker.chat.length = 0
        tracker.allChats.length = 0
        runs = 0
    }

    beforeEach(() => {
        const fresh = $state({ db: makeDb(), selected: 0 })
        state = fresh
        tracker = {
            character: [],
            chat: [],
            allChats: [],
            botPreset: false,
            modules: false,
            loadouts: false,
            plugins: false,
            pluginCustomStorage: false,
        }
        runs = 0
        cleanup = $effect.root(() => {
            registerSaveChangeTracking({
                tracker,
                getDb: () => state.db,
                getSelectedIndex: () => state.selected,
                onChange: () => {
                    runs++
                },
            })
        })
        flushSync()
    })

    afterEach(() => {
        cleanup()
    })

    it('marks the selected character, its current chat and all its chats on start', () => {
        expect(runs).toBe(4)
        expect(tracker.character).toEqual(['cha-a'])
        expect(tracker.chat).toEqual([['cha-a', 'a2']])
        expect(tracker.allChats).toEqual(['cha-a'])
    })

    it('a streaming update of the current chat only re-runs the current chat effect', () => {
        resetTracker()
        const chat = state.db.characters[0].chats[1]
        chat.message[chat.message.length - 1].data += ' more'
        state.db.characters[0].reloadKeys += 1
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.character).toEqual(['cha-a'])
        expect(tracker.chat).toEqual([['cha-a', 'a2']])
        expect(tracker.allChats).toEqual([])

        resetTracker()
        chat.message.push({ role: 'char', data: 'new message' })
        state.db.characters[0].chats[1].isStreaming = true
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.allChats).toEqual([])
    })

    it('a change in another chat marks all chats dirty', () => {
        resetTracker()
        state.db.characters[0].chats[2].message[0].data = 'edited'
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.character).toEqual(['cha-a'])
        expect(tracker.chat).toEqual([])
        expect(tracker.allChats).toEqual(['cha-a'])
    })

    it('adding or removing chats marks all chats dirty', () => {
        resetTracker()
        state.db.characters[0].chats.push(makeChat('a4', 1))
        flushSync()
        expect(tracker.allChats).toEqual(['cha-a'])

        resetTracker()
        state.db.characters[0].chats.splice(0, 1)
        flushSync()
        expect(tracker.allChats).toEqual(['cha-a'])
    })

    it('a root setting change marks the selected character without chats', () => {
        resetTracker()
        state.db.theme = 'light'
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.character).toEqual(['cha-a'])
        expect(tracker.chat).toEqual([])
        expect(tracker.allChats).toEqual([])
    })

    it('a character field change does not touch the chat effects', () => {
        resetTracker()
        state.db.characters[0].name = 'A2'
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.character).toEqual(['cha-a'])
        expect(tracker.chat).toEqual([])
        expect(tracker.allChats).toEqual([])
    })

    it('changing the chat page marks the new current chat', () => {
        resetTracker()
        state.db.characters[0].chatPage = 2
        flushSync()
        expect(tracker.character).toEqual(['cha-a'])
        expect(tracker.chat).toEqual([['cha-a', 'a3']])
        expect(tracker.allChats).toEqual(['cha-a'])
    })

    it('changing the selected character tracks the new one', () => {
        resetTracker()
        state.selected = 1
        flushSync()
        expect(tracker.character).toEqual(['cha-b'])
        expect(tracker.chat).toEqual([['cha-b', 'b1']])
        expect(tracker.allChats).toEqual(['cha-b'])

        resetTracker()
        state.db.characters[0].chats[0].message[0].data = 'not selected anymore'
        flushSync()
        expect(runs).toBe(0)
    })

    it('deselecting the character schedules a save without marking anything dirty', () => {
        resetTracker()
        state.selected = -1
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.character).toEqual([])
        expect(tracker.chat).toEqual([])
        expect(tracker.allChats).toEqual([])
    })

    it('deleting a non-selected character and then deselecting schedules a save', () => {
        state.selected = 1
        flushSync()
        resetTracker()
        state.db.characters.splice(0, 1)
        state.selected = -1
        flushSync()
        expect(runs).toBeGreaterThan(0)
    })

    it('does nothing for the character effects when no character is selected', () => {
        state.selected = -1
        flushSync()
        resetTracker()
        state.db.theme = 'light'
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.character).toEqual([])
        state.db.characters[0].name = 'A2'
        state.db.characters[0].chats[1].message[0].data = 'edited'
        flushSync()
        expect(runs).toBe(1)
        expect(tracker.character).toEqual([])
        expect(tracker.chat).toEqual([])
        expect(tracker.allChats).toEqual([])
    })
})

describe('createSaveTracking', () => {
    let state: { db: ReturnType<typeof makeDb> }
    let tracker: toSaveType
    let onChange: Mock<() => void>
    let onRevive: Mock<() => void>
    let tracking: SaveTracking

    /** Runs a change and the flush it causes; returns the error the flush threw, if any. */
    function change(fn: () => void) {
        try {
            flushSync(fn)
            return null
        } catch (error) {
            return error
        }
    }

    beforeEach(() => {
        vi.useFakeTimers()
        const fresh = $state({ db: makeDb() })
        state = fresh
        tracker = {
            character: [],
            chat: [],
            allChats: [],
            botPreset: false,
            modules: false,
            loadouts: false,
            plugins: false,
            pluginCustomStorage: false,
        }
        onChange = vi.fn<() => void>()
        onRevive = vi.fn<() => void>()
        tracking = createSaveTracking({
            tracker,
            getDb: () => state.db,
            selectedCharID: writable(0),
            onChange,
            onRevive,
        })
        tracking.start()
        flushSync()
        vi.advanceTimersByTime(500)
        onChange.mockClear()
    })

    afterEach(() => {
        tracking.stop()
        vi.useRealTimers()
    })

    it('reports a change once it settles', () => {
        change(() => {
            state.db.characters[0].chats[1].message.push({ role: 'user', data: 'hello' })
        })
        expect(onChange).not.toHaveBeenCalled()
        vi.advanceTimersByTime(500)
        expect(onChange).toHaveBeenCalledTimes(1)
        expect(tracker.chat[0]).toEqual(['cha-a', 'a2'])
    })

    it('revive recovers tracking stalled by another effect that threw', () => {
        const broken = $state({ value: 0 })
        const destroyBroken = $effect.root(() => {
            $effect(() => {
                if (broken.value > 0) {
                    throw new Error('unrelated effect failed')
                }
            })
        })
        flushSync()
        const chat = state.db.characters[0].chats[1]

        //the broken effect throws in the same flush as a change to the current chat
        expect(change(() => {
            broken.value = 1
            chat.message.push({ role: 'user', data: 'lost' })
        })).toBeInstanceOf(Error)
        vi.advanceTimersByTime(500)

        //Svelte leaves the current chat effect dirty, and later changes to that chat do not
        //schedule it again. If this starts failing after a Svelte update, the stall may have
        //been fixed upstream.
        change(() => {
            chat.message.push({ role: 'char', data: 'also lost' })
        })
        vi.advanceTimersByTime(500)
        expect(onChange).not.toHaveBeenCalled()

        tracker.character.length = 0
        tracker.chat.length = 0
        tracker.allChats.length = 0
        tracking.revive()
        vi.advanceTimersByTime(1000)
        expect(onRevive).toHaveBeenCalledTimes(1)
        flushSync()
        vi.advanceTimersByTime(500)
        expect(onChange).toHaveBeenCalledTimes(1)
        expect(tracker.chat).toEqual([['cha-a', 'a2']])

        onChange.mockClear()
        change(() => {
            chat.message.push({ role: 'user', data: 'saved' })
        })
        vi.advanceTimersByTime(500)
        expect(onChange).toHaveBeenCalledTimes(1)

        destroyBroken()
    })

    it('revives once per burst of errors and at most every 10 seconds', () => {
        tracking.revive()
        tracking.revive()
        tracking.revive()
        vi.advanceTimersByTime(1000)
        expect(onRevive).toHaveBeenCalledTimes(1)

        //another error soon after waits for the interval, but is not dropped
        vi.advanceTimersByTime(2000)
        tracking.revive()
        vi.advanceTimersByTime(7000)
        expect(onRevive).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(1000)
        expect(onRevive).toHaveBeenCalledTimes(2)
    })

    it('does nothing after stop', () => {
        tracking.revive()
        tracking.stop()
        vi.advanceTimersByTime(20000)
        tracking.revive()
        vi.advanceTimersByTime(20000)
        expect(onRevive).not.toHaveBeenCalled()
        change(() => {
            state.db.characters[0].chats[1].message.push({ role: 'user', data: 'after stop' })
        })
        vi.advanceTimersByTime(500)
        expect(onChange).not.toHaveBeenCalled()
    })
})
