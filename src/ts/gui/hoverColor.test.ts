import { describe, expect, test, vi } from 'vitest'

vi.mock('../storage/database.svelte', () => ({}))
vi.mock('../globalApi.svelte', () => ({}))
vi.mock('../util', () => ({}))
vi.mock('../alert', () => ({}))
vi.mock('../lite', () => ({}))
vi.mock('../stores.svelte', () => ({}))
vi.mock('./radius', () => ({}))

import { colorSchemePresets, getHoverColor } from './colorscheme'

function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string) {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (high + 0.05) / (low + 0.05)
}

describe('hover color', () => {
    // WCAG 1.4.11 asks for 3:1 on icons
    test.each(Object.entries(colorSchemePresets))('is readable on the %s scheme', (_name, scheme) => {
        const color = getHoverColor(scheme.type)
        expect(contrast(color, scheme.bgcolor)).toBeGreaterThanOrEqual(3)
        expect(contrast(color, scheme.darkbg)).toBeGreaterThanOrEqual(3)
    })
})
