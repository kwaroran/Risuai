import { externalLinkConfirmStore } from "./stores.svelte"

// Only app code can register a container. Rendered markdown can supply arbitrary attributes.
const trustedContainers = new WeakSet<Element>()

export function trustAppLinks(container: Element) {
    trustedContainers.add(container)
    return {
        destroy() {
            trustedContainers.delete(container)
        },
    }
}

function findGuardedURL(e: MouseEvent): string | null {
    if (e.defaultPrevented) {
        return null
    }

    const path = e.composedPath()
    const anchorIndex = path.findIndex((node) => node instanceof HTMLAnchorElement)
    if (anchorIndex === -1) {
        return null
    }

    const anchor = path[anchorIndex] as HTMLAnchorElement
    // A cross-origin download may be handled as ordinary navigation.
    if (!anchor.hasAttribute('href')) {
        return null
    }

    const trusted = path.slice(anchorIndex).some(
        (node) => node instanceof Element && trustedContainers.has(node)
    )
    if (trusted) {
        return null
    }

    let url: URL
    try {
        url = new URL(anchor.href, location.href)
    } catch {
        return null
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return null
    }

    // Links back into Risuai itself don't leave the app.
    if (url.origin === location.origin) {
        return null
    }

    return url.href
}

function onLinkClick(e: MouseEvent) {
    // Left click (with or without modifier keys) and middle click are the ways a link gets opened.
    if (e.type === 'click' && e.button !== 0) {
        return
    }
    if (e.type === 'auxclick' && e.button !== 1) {
        return
    }

    const url = findGuardedURL(e)
    if (!url) {
        return
    }

    e.preventDefault()
    externalLinkConfirmStore.url = url
}

let installed = false

/**
 * Makes every external link in the app (chat messages, creator notes, markdown alerts...)
 * ask for confirmation before it opens, instead of opening on the first click.
 */
export function initExternalLinkGuard() {
    if (installed) {
        return
    }
    installed = true
    window.addEventListener('click', onLinkClick, true)
    window.addEventListener('auxclick', onLinkClick, true)
}
