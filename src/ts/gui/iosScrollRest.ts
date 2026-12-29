/**
 * iOS Safari can leave a blurred layer over the top band of the page after the person returns from
 * another app. The layer blocks taps under it and Safari clears it only once the document has
 * scrolled. Risuai never scrolls its document (the body is clipped and the content scrolls inside
 * inner containers), so the document always rests at scrollY 0 and the layer stays, covering the
 * sidebar toggle. Keeping the document resting 1px below the top avoids it; the CSS for
 * `html.risu-ios-rest` (styles.css) makes the body 1px taller and stops overscroll, so the rest is
 * invisible and does not bring back pull-to-refresh.
 */

export const IOS_REST_CLASS = 'risu-ios-rest'
export const IOS_REST_OFFSET = 1
export const IOS_REST_SETTLE_MS = 250

const otherIosBrowsers = /(CriOS|FxiOS|EdgiOS|OPiOS|GSA)\//

/**
 * Whether this is Safari's own browser UI on iOS or iPadOS.
 * iPadOS reports a Mac user agent, so a Mac with touch points counts as an iPad.
 * A home screen web app (`standalone`) has no Safari UI and is left alone.
 */
export function isIosSafariBrowser(userAgent: string, maxTouchPoints: number, standalone: boolean): boolean {
    if (standalone) {
        return false
    }
    const ios = /iP(hone|od|ad)/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
    return ios && /Safari\//.test(userAgent) && !otherIosBrowsers.test(userAgent)
}

export interface ScrollRestWindow {
    readonly scrollY: number
    scrollTo(x: number, y: number): void
    addEventListener(type: 'resize' | 'scroll', listener: () => void, options?: AddEventListenerOptions): void
    removeEventListener(type: 'resize' | 'scroll', listener: () => void): void
    requestAnimationFrame(callback: () => void): number
    setTimeout(callback: () => void, ms: number): number
    clearTimeout(id: number): void
}

/**
 * Keeps the document resting IOS_REST_OFFSET px below the top: at once, after a run of resize events
 * settles (returning from the app switcher sends only resizes), and whenever a scroll brings it back
 * above the offset. Returns a function that stops it and removes the class.
 */
export function startIosScrollRest(win: ScrollRestWindow, root: { classList: DOMTokenList }): () => void {
    root.classList.add(IOS_REST_CLASS)
    const rest = () => {
        if (win.scrollY < IOS_REST_OFFSET) {
            win.scrollTo(0, IOS_REST_OFFSET)
        }
    }
    let settle: number | undefined
    const onResize = () => {
        if (settle !== undefined) {
            win.clearTimeout(settle)
        }
        settle = win.setTimeout(() => {
            settle = undefined
            rest()
        }, IOS_REST_SETTLE_MS)
    }
    const onScroll = () => {
        if (win.scrollY < IOS_REST_OFFSET) {
            win.requestAnimationFrame(rest)
        }
    }
    win.addEventListener('resize', onResize, { passive: true })
    win.addEventListener('scroll', onScroll, { passive: true })
    rest()
    return () => {
        if (settle !== undefined) {
            win.clearTimeout(settle)
        }
        win.removeEventListener('resize', onResize)
        win.removeEventListener('scroll', onScroll)
        root.classList.remove(IOS_REST_CLASS)
    }
}
