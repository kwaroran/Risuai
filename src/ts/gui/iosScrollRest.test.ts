import { describe, expect, it } from 'vitest'
import { IOS_REST_CLASS, IOS_REST_SETTLE_MS, isIosSafariBrowser, startIosScrollRest, type ScrollRestWindow } from './iosScrollRest'

const iphoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1'
const iphoneChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1'
const ipadSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Safari/605.1.15'
const macSafari = ipadSafari
const macChrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

describe('isIosSafariBrowser', () => {
    it('is true for Safari on iPhone and on iPadOS, which reports a Mac with touch', () => {
        expect(isIosSafariBrowser(iphoneSafari, 5, false)).toBe(true)
        expect(isIosSafariBrowser(ipadSafari, 5, false)).toBe(true)
    })

    it('is false for other iOS browsers, desktop browsers and home screen web apps', () => {
        expect(isIosSafariBrowser(iphoneChrome, 5, false)).toBe(false)
        expect(isIosSafariBrowser(macSafari, 0, false)).toBe(false)
        expect(isIosSafariBrowser(macChrome, 0, false)).toBe(false)
        expect(isIosSafariBrowser(iphoneSafari, 5, true)).toBe(false)
    })
})

function fakeWindow(scrollY = 0) {
    const listeners: Record<string, (() => void)[]> = { resize: [], scroll: [] }
    const timers = new Map<number, () => void>()
    const frames: (() => void)[] = []
    let nextTimer = 1
    const calls: number[] = []
    const win: ScrollRestWindow & { y: number } = {
        y: scrollY,
        get scrollY() { return this.y },
        scrollTo(_x, y) { calls.push(y); this.y = y },
        addEventListener(type, listener) { listeners[type].push(listener) },
        removeEventListener(type, listener) { listeners[type] = listeners[type].filter((one) => one !== listener) },
        requestAnimationFrame(callback) { frames.push(callback); return frames.length },
        setTimeout(callback, ms) { expect(ms).toBe(IOS_REST_SETTLE_MS); timers.set(nextTimer, callback); return nextTimer++ },
        clearTimeout(id) { timers.delete(id) },
    }
    const fire = (type: 'resize' | 'scroll') => listeners[type].forEach((one) => one())
    const runTimers = () => { const pending = [...timers.values()]; timers.clear(); pending.forEach((one) => one()) }
    const runFrames = () => frames.splice(0).forEach((one) => one())
    return { win, calls, fire, runTimers, runFrames, listeners, timers }
}

function fakeRoot() {
    const names = new Set<string>()
    return { names, classList: { add: (name: string) => names.add(name), remove: (name: string) => names.delete(name) } as unknown as DOMTokenList }
}

describe('startIosScrollRest', () => {
    it('marks the root and rests the document 1px below the top at once', () => {
        const { win, calls } = fakeWindow(0)
        const root = fakeRoot()
        startIosScrollRest(win, root)
        expect(root.names.has(IOS_REST_CLASS)).toBe(true)
        expect(calls).toEqual([1])
    })

    it('rests again only after a run of resizes settles, as when returning from the app switcher', () => {
        const { win, calls, fire, runTimers, timers } = fakeWindow(1)
        startIosScrollRest(win, fakeRoot())
        expect(calls).toEqual([])
        win.y = 0
        fire('resize'); fire('resize'); fire('resize')
        expect(timers.size).toBe(1)
        expect(calls).toEqual([])
        runTimers()
        expect(calls).toEqual([1])
    })

    it('rests again on the next frame when a scroll brings the document back to the top, and not otherwise', () => {
        const { win, calls, fire, runFrames } = fakeWindow(1)
        startIosScrollRest(win, fakeRoot())
        fire('scroll')
        runFrames()
        expect(calls).toEqual([])
        win.y = 0
        fire('scroll')
        expect(calls).toEqual([])
        runFrames()
        expect(calls).toEqual([1])
    })

    it('stops listening and removes the class when stopped', () => {
        const { win, calls, fire, runTimers, listeners } = fakeWindow(1)
        const root = fakeRoot()
        const stop = startIosScrollRest(win, root)
        fire('resize')
        stop()
        runTimers()
        expect(calls).toEqual([])
        expect(listeners.resize).toEqual([])
        expect(listeners.scroll).toEqual([])
        expect(root.names.has(IOS_REST_CLASS)).toBe(false)
    })
})
