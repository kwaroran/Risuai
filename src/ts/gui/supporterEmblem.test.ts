import { describe, expect, it } from 'vitest'
import { drawSupporterEmblem, getEmblemHue, getSupporterEmblem, isEmblemDrawn } from './supporterEmblem'

const NAMES = ['Aster', 'aster', 'As ter', '별지기', '月見草', 'a', 'Moon_Rabbit-07', '🦊', 'Lorem ipsum dolor']

const dotsIn = (path: string) => path.split('M').slice(1)

describe('getSupporterEmblem', () => {
    it('draws previews without retaining the search text', () => {
        const name = 'Preview only'
        const preview = drawSupporterEmblem(name)
        expect(isEmblemDrawn(name)).toBe(false)
        expect(getSupporterEmblem(name)).toEqual(preview)
        expect(isEmblemDrawn(name)).toBe(true)
    })

    // A failure here means everyone's emblem has changed.
    it('keeps drawing the emblems people already have', () => {
        const emblem = getSupporterEmblem('Aster')
        expect(emblem).toMatchInlineSnapshot(`
          {
            "accents": "M-5.5 -0.87h0M-3.5 -4.33h0M3.5 -4.33h0M-2 5.2h0M2 5.2h0M5.5 -0.87h0M-2.5 0.87h0M-0.5 -2.6h0M0.5 -2.6h0M-2 1.73h0M2 1.73h0M2.5 0.87h0M-2.5 -0.87h0M-2 -1.73h0M2 -1.73h0M-0.5 2.6h0M0.5 2.6h0M2.5 -0.87h0",
            "dots": "M-4.5 -2.6h0M4.5 -2.6h0M0 5.2h0M-4 -1.73h0M-3.5 -2.6h0M3.5 -2.6h0M-0.5 4.33h0M0.5 4.33h0M4 -1.73h0M-5 -1.73h0M-4 -3.46h0M4 -3.46h0M-1 5.2h0M1 5.2h0M5 -1.73h0M-4.5 -0.87h0M-3 -3.46h0M3 -3.46h0M-1.5 4.33h0M1.5 4.33h0M4.5 -0.87h0M-3.5 -0.87h0M-2.5 -2.6h0M2.5 -2.6h0M-1 3.46h0M1 3.46h0M3.5 -0.87h0M-3 -1.73h0M3 -1.73h0M0 3.46h0M-3 0h0M-1.5 -2.6h0M1.5 -2.6h0M-1.5 2.6h0M1.5 2.6h0M3 0h0M-4 0h0M-2 -3.46h0M2 -3.46h0M-2 3.46h0M2 3.46h0M4 0h0",
            "hue": 176,
          }
        `)
        expect(NAMES.map(getEmblemHue)).toMatchInlineSnapshot(`
          [
            176,
            189,
            307,
            285,
            349,
            308,
            182,
            340,
            327,
          ]
        `)
    })

    it('lights the same number of dots for everyone', () => {
        // Five groups of 12, and a first draw of two 6s with only 12s left.
        for (const name of [...NAMES, 'Supporter191656', 'Supporter476']) {
            const { dots, accents } = getSupporterEmblem(name)
            const all = [...dotsIn(dots), ...dotsIn(accents)]
            expect(dotsIn(accents)).toHaveLength(18)
            expect(all).toHaveLength(60)
            expect(new Set(all).size).toBe(60)
        }
    })

    it('tells apart names that differ only in case or spaces', () => {
        const paths = ['Aster', 'aster', 'As ter'].map((name) => getSupporterEmblem(name).dots)
        expect(new Set(paths).size).toBe(3)
    })

    it('knows the hue before the emblem is drawn', () => {
        for (const name of NAMES) {
            expect(getEmblemHue(name)).toBe(getSupporterEmblem(name).hue)
        }
    })
})
