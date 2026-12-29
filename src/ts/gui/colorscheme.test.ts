import { describe, expect, it, vi } from 'vitest'

vi.mock('../storage/database.svelte', () => ({}))
vi.mock('../globalApi.svelte', () => ({}))
vi.mock('../util', () => ({}))
vi.mock('../alert', () => ({}))
vi.mock('../lite', () => ({}))
vi.mock('../stores.svelte', () => ({}))
vi.mock('./radius', () => ({}))

import { colorSchemePresets, updateSavedSecondaryTextColor, type ColorScheme } from './colorscheme'

function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map((i) => {
        const channel = parseInt(hex.slice(i, i + 2), 16) / 255
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string) {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (light + 0.05) / (dark + 0.05)
}

const presets = Object.entries(colorSchemePresets) as [string, ColorScheme][]

describe('preset secondary text color', () => {
    it.each(presets)('%s is readable on the page and panel backgrounds', (_name, scheme) => {
        expect(contrast(scheme.textcolor2, scheme.bgcolor)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(scheme.textcolor2, scheme.darkbg)).toBeGreaterThanOrEqual(4.5)
    })
})

describe('updateSavedSecondaryTextColor', () => {
    const saved = (name: string, textcolor2: string): ColorScheme => ({
        ...colorSchemePresets[name],
        textcolor2,
    })

    it.each([
        ['default', '#64748b'],
        ['light', '#64748b'],
        ['nature', '#4d908e'],
        ['realblack', '#64748b'],
        ['monokai-light', '#75715e'],
        ['lite', '#64748b'],
    ])('moves a saved copy of %s to the current preset', (name, oldColor) => {
        const scheme = saved(name, oldColor)
        updateSavedSecondaryTextColor(name, scheme)
        expect(scheme).toEqual(colorSchemePresets[name])
    })

    it('leaves a custom scheme alone even if it uses an old preset color', () => {
        const scheme = saved('default', '#64748b')
        updateSavedSecondaryTextColor('custom', scheme)
        expect(scheme.textcolor2).toBe('#64748b')
    })

    it('leaves a color that is not the old preset color alone', () => {
        const scheme = saved('nature', '#ffffff')
        updateSavedSecondaryTextColor('nature', scheme)
        expect(scheme.textcolor2).toBe('#ffffff')
    })

    it('leaves the color alone when the name does not match the saved colors', () => {
        const scheme = saved('default', '#64748b')
        updateSavedSecondaryTextColor('light', scheme)
        expect(scheme.textcolor2).toBe('#64748b')
    })

    it('ignores presets that did not change and unknown names', () => {
        const scheme = saved('cherry', '#64748b')
        updateSavedSecondaryTextColor('cherry', scheme)
        updateSavedSecondaryTextColor('no-such-preset', scheme)
        expect(scheme.textcolor2).toBe('#64748b')
    })
})
