import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'

vi.mock('./globalApi.svelte', () => ({ globalFetch: vi.fn() }))
vi.mock('./util', () => ({
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
}))

import { startObserveDom } from './observer.svelte'

class FakeAudio extends EventTarget {
    static played: FakeAudio[] = []
    static rejected = new Set<string>()
    #volume = 1
    get volume() {
        return this.#volume
    }
    set volume(value: number) {
        // Browsers throw here too
        if (!(value >= 0 && value <= 1)) {
            throw new DOMException('invalid volume', 'IndexSizeError')
        }
        this.#volume = value
    }
    constructor(public src: string) {
        super()
    }
    play() {
        FakeAudio.played.push(this)
        return FakeAudio.rejected.has(this.src)
            ? Promise.reject(new DOMException('blocked', 'NotAllowedError'))
            : Promise.resolve()
    }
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
    FakeAudio.rejected.clear()
})

afterEach(() => {
    document.body.innerHTML = ''
    // Release the bgm that is still playing, since the module keeps it between tests
    FakeAudio.played.at(-1)?.dispatchEvent(new Event('ended'))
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

test('keeps one dismissal listener across repeated right clicks and closes the latest menu', () => {
    document.body.innerHTML = '<pre x-hl-lang="js">first</pre><pre x-hl-lang="ts">second</pre>'
    const blocks = document.querySelectorAll('pre')
    const add = vi.spyOn(document, 'addEventListener')
    try {
        for (let i = 0; i < 10; i++) {
            rightClick(blocks[i % 2])
        }
        expect(document.querySelectorAll('#code-contextmenu')).toHaveLength(1)
        expect(add.mock.calls.filter(([event]) => event === 'click')).toHaveLength(1)
        document.body.click()
        expect(document.getElementById('code-contextmenu')).toBeNull()

        rightClick(blocks[0])
        expect(document.getElementById('code-contextmenu')).not.toBeNull()
        document.body.click()
        expect(document.getElementById('code-contextmenu')).toBeNull()
    } finally {
        add.mockRestore()
        document.body.click()
    }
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

test('plays another bgm after one fails to load', async () => {
    document.body.innerHTML = '<div risu-ctrl="bgm___auto___broken.mp3"></div>'
    await vi.advanceTimersByTimeAsync(100)
    FakeAudio.played[0].dispatchEvent(new Event('error'))

    document.body.innerHTML += '<div risu-ctrl="bgm___auto___good.mp3"></div>'
    await vi.advanceTimersByTimeAsync(1000)

    expect(FakeAudio.played.map((audio) => audio.src)).toEqual(['broken.mp3', 'good.mp3'])
})

test('retries a blocked bgm after a delay instead of on every poll', async () => {
    FakeAudio.rejected.add('blocked.mp3')
    document.body.innerHTML = '<div risu-ctrl="bgm___auto___blocked.mp3"></div>'

    await vi.advanceTimersByTimeAsync(4000)
    expect(FakeAudio.played).toHaveLength(1)

    FakeAudio.rejected.clear()
    await vi.advanceTimersByTimeAsync(8000)
    expect(FakeAudio.played).toHaveLength(2)
})

test('ignores a late error from a bgm that already ended', async () => {
    document.body.innerHTML = '<div risu-ctrl="bgm___auto___late.mp3"></div>'
    await vi.advanceTimersByTimeAsync(100)
    const first = FakeAudio.played[0]
    first.dispatchEvent(new Event('ended'))
    await vi.advanceTimersByTimeAsync(100)
    expect(FakeAudio.played).toHaveLength(2)

    first.dispatchEvent(new Event('error'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeAudio.played).toHaveLength(2)
})


test.each([
    ['invalid', 0.5],
    ['2', 1],
    ['-1', 0],
    ['0.3', 0.3],
])('plays a bgm whose volume is %s at %d', async (volume, expected) => {
    document.body.innerHTML = `<div risu-ctrl="bgm___${volume}___volume.mp3"></div>`

    await vi.advanceTimersByTimeAsync(200)

    expect(FakeAudio.played.map((audio) => audio.volume)).toEqual([expected])
})

test('skips a bgm without a source', async () => {
    document.body.innerHTML =
        '<div risu-ctrl="bgm___auto___"></div><div risu-ctrl="bgm___auto"></div><div risu-ctrl="bgm___auto___good.mp3"></div>'

    await vi.advanceTimersByTimeAsync(1000)

    expect(FakeAudio.played.map((audio) => audio.src)).toEqual(['good.mp3'])
})
