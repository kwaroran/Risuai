import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'

vi.mock('./globalApi.svelte', () => ({ globalFetch: vi.fn() }))
vi.mock('./util', () => ({
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}))

import { startObserveDom } from './observer.svelte'

class FakeAudio extends EventTarget {
    static played: FakeAudio[] = []
    volume = 1
    constructor(public src: string) {
        super()
    }
    play() {
        FakeAudio.played.push(this)
        return Promise.resolve()
    }
    remove() {}
}

function rightClick(target: Element) {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    return event
}

beforeAll(() => {
    // The polling loop never ends, so it is started once and driven by fake timers
    vi.useFakeTimers()
    vi.stubGlobal('Audio', FakeAudio)
    void startObserveDom()
})

beforeEach(() => {
    FakeAudio.played = []
})

afterEach(() => {
    document.body.innerHTML = ''
})

test('does not add listeners to code blocks while polling', async () => {
    document.body.innerHTML = '<pre x-hl-lang="js"><code>let a</code></pre>'
    const addListener = vi.spyOn(document.querySelector('pre')!, 'addEventListener')

    await vi.advanceTimersByTimeAsync(1000)

    expect(addListener).not.toHaveBeenCalled()
})

test('opens one menu when the inside of a code block is right-clicked', async () => {
    document.body.innerHTML = '<pre x-hl-lang="js"><code>let a</code></pre>'
    await vi.advanceTimersByTimeAsync(1000)
    const createElement = vi.spyOn(document, 'createElement')

    const event = rightClick(document.querySelector('code')!)

    // The menu and its two options
    expect(createElement).toHaveBeenCalledTimes(3)
    createElement.mockRestore()
    expect(event.defaultPrevented).toBe(true)
    expect(document.querySelectorAll('#code-contextmenu')).toHaveLength(1)

    document.body.click()
    expect(document.getElementById('code-contextmenu')).toBeNull()
})

test('keeps the native menu outside code blocks', () => {
    document.body.innerHTML = '<p>text</p>'

    expect(rightClick(document.querySelector('p')!).defaultPrevented).toBe(false)
    expect(document.getElementById('code-contextmenu')).toBeNull()
})

test('plays the bgm once at a time and restarts it after it ends', async () => {
    document.body.innerHTML = '<div risu-ctrl="bgm___auto___song.mp3"></div>'

    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeAudio.played).toHaveLength(1)
    expect(FakeAudio.played[0].src).toBe('song.mp3')
    expect(FakeAudio.played[0].volume).toBe(0.5)

    FakeAudio.played[0].dispatchEvent(new Event('ended'))
    await vi.advanceTimersByTimeAsync(200)
    expect(FakeAudio.played).toHaveLength(2)
})
