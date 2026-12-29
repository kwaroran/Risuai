// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { externalLinkConfirmStore } from './stores.svelte'
import { initExternalLinkGuard, trustAppLinks } from './externalLinkGuard'

vi.mock('./stores.svelte', () => ({ externalLinkConfirmStore: { url: '' } }))

beforeAll(initExternalLinkGuard)

afterEach(() => {
    externalLinkConfirmStore.url = ''
    document.body.replaceChildren()
})

function activate(target: Element, middle = false) {
    const event = new MouseEvent(middle ? 'auxclick' : 'click', {
        button: middle ? 1 : 0,
        bubbles: true,
        composed: true,
        cancelable: true,
    })
    // Observe the guard before stopping the browser's own link activation.
    let guarded = false
    target.addEventListener(event.type, stopNavigation, { once: true })
    function stopNavigation(e: Event) {
        guarded = e.defaultPrevented
        e.preventDefault()
    }
    target.dispatchEvent(event)
    return guarded
}

const destination = 'https://example.org/guide'

it('requires confirmation for external links regardless of attributes in rendered content', () => {
    const container = document.createElement('div')
    container.setAttribute('data-risu-trusted-links', '')
    const anchor = document.createElement('a')
    anchor.href = destination
    container.append(anchor)
    document.body.append(container)
    expect(activate(anchor)).toBe(true)
    expect(externalLinkConfirmStore.url).toBe(destination)
})

it('confirms an external destination even when marked as a download', () => {
    const anchor = document.createElement('a')
    anchor.href = destination
    anchor.download = 'file'
    document.body.append(anchor)
    expect(activate(anchor)).toBe(true)
    expect(externalLinkConfirmStore.url).toBe(destination)
})

it('keeps the exception local to the registered guide while mounted', () => {
    const guide = document.createElement('ol')
    const anchor = document.createElement('a')
    anchor.href = destination
    guide.append(anchor)
    document.body.append(guide)
    const action = trustAppLinks(guide)
    expect(activate(anchor)).toBe(false)
    expect(externalLinkConfirmStore.url).toBe('')
    action.destroy()
    expect(activate(anchor)).toBe(true)
})

it('handles middle clicks on a nested element in a shadow root', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const anchor = document.createElement('a')
    anchor.href = destination
    const span = document.createElement('span')
    anchor.append(span)
    host.attachShadow({ mode: 'open' }).append(anchor)
    expect(activate(span, true)).toBe(true)
    expect(externalLinkConfirmStore.url).toBe(destination)
})

it.each(['/help', 'blob:https://example.org/id', 'mailto:user@example.org'])('leaves %s alone', (href) => {
    const anchor = document.createElement('a')
    anchor.href = href
    document.body.append(anchor)
    expect(activate(anchor)).toBe(false)
    expect(externalLinkConfirmStore.url).toBe('')
})
