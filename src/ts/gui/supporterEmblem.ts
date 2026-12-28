/**
 * Emblems for the supporter page.
 *
 * An emblem is drawn from the name alone, so it looks the same on every device and
 * needs no storage. Each one lights the same number of dots at the same size: only
 * the arrangement and the hue differ, so nobody gets a better one than anybody else.
 * Case and spaces count on purpose, "Aster" and "aster" are two people.
 *
 * Any change to the numbers or to the order of the random draws below gives everyone
 * a different emblem.
 */
import { createRng } from './auroraArt'

export interface SupporterEmblem {
    hue: number
    /** Path of the plain dots; every dot is a zero-length line with a round cap */
    dots: string
    /** Path of the dots in the accent hue */
    accents: string
}

/** Axial coordinates on a hexagonal grid */
type Cell = readonly [number, number]

const RINGS = 6
const LIT_DOTS = 60
const ACCENT_DOTS = 18

const NEIGHBORS: Cell[] = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]]

const CELLS: Cell[] = []
for (let q = -RINGS; q <= RINGS; q++) {
    for (let r = -RINGS; r <= RINGS; r++) {
        if (Math.abs(q + r) <= RINGS) {
            CELLS.push([q, r])
        }
    }
}

const keyOf = (q: number, r: number) => `${q},${r}`
const turn = ([q, r]: Cell): Cell => [-r, q + r]

/** Groups the cells that light up together when a pattern repeats around the center */
function repeatGroups(sixths: number, mirror?: (cell: Cell) => Cell): Cell[][] {
    const seen = new Set<string>()
    const groups: Cell[][] = []
    for (const start of CELLS) {
        if (seen.has(keyOf(...start))) {
            continue
        }
        const group = new Map<string, Cell>()
        let cell = start
        for (let turned = 0; turned < 6; turned += sixths) {
            group.set(keyOf(...cell), cell)
            if (mirror) {
                const mirrored = mirror(cell)
                group.set(keyOf(...mirrored), mirrored)
            }
            for (let i = 0; i < sixths; i++) {
                cell = turn(cell)
            }
        }
        for (const key of group.keys()) {
            seen.add(key)
        }
        groups.push([...group.values()])
    }
    return groups
}

/** Six petals, a pinwheel, and three petals either way up */
const PATTERNS = [
    repeatGroups(1, ([q, r]) => [r, q]),
    repeatGroups(1),
    repeatGroups(2, ([q, r]) => [r, q]),
    repeatGroups(2, ([q, r]) => [-r, -q]),
]

function pathOf(cells: Cell[]): string {
    return cells.map(([q, r]) => `M${+(q + r / 2).toFixed(2)} ${+(r * 0.866).toFixed(2)}h0`).join('')
}

/** Every dot of the grid, drawn faintly behind the larger emblems */
export const EMBLEM_GRID = pathOf(CELLS)

function hashName(name: string): number {
    let hash = 2166136261
    for (const char of name.normalize('NFC')) {
        hash ^= char.codePointAt(0)!
        hash = Math.imul(hash, 16777619)
    }
    hash ^= hash >>> 15
    hash = Math.imul(hash, 2246822507)
    return (hash ^ (hash >>> 13)) >>> 0
}

/** Greens to pinks; the reds and yellows left out read as warnings */
const pickHue = (random: () => number) => Math.round(165 + random() * 190)

/** The hue alone, for a tile whose dots are still to be drawn */
export function getEmblemHue(name: string): number {
    const random = createRng(hashName(name))
    random() // the pattern
    return pickHue(random)
}

const drawn = new Map<string, SupporterEmblem>()

export function isEmblemDrawn(name: string): boolean {
    return drawn.has(name)
}

export function getSupporterEmblem(name: string): SupporterEmblem {
    const cached = drawn.get(name)
    if (cached) {
        return cached
    }

    const emblem = drawSupporterEmblem(name)
    drawn.set(name, emblem)
    return emblem
}

/** Preview names are transient and should never be stored in the supporter cache. */
export function drawSupporterEmblem(name: string): SupporterEmblem {
    const random = createRng(hashName(name))
    const groups = PATTERNS[Math.floor(random() * PATTERNS.length)]
    const hue = pickHue(random)

    /** Soft noise, so the dots gather into petals instead of scattering */
    const makeNoise = () => {
        const values = new Map<string, number>()
        for (const group of groups) {
            const value = random()
            for (const cell of group) {
                values.set(keyOf(...cell), value)
            }
        }
        return ([q, r]: Cell) => {
            let sum = values.get(keyOf(q, r))! * 1.5
            let weight = 1.5
            for (const [dq, dr] of NEIGHBORS) {
                const value = values.get(keyOf(q + dq, r + dr))
                if (value !== undefined) {
                    sum += value
                    weight++
                }
            }
            return sum / weight
        }
    }

    /** Takes the groups with the most noise until exactly `count` dots are picked */
    const pick = (from: Cell[][], count: number): Cell[][] => {
        // Preserve the original draw order, including retries when two groups
        // of 6 leave no room for a 12. On the last pass take the largest first.
        const maxAttempts = 8
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const noise = makeNoise()
            const ranked = from
                .map((group) => ({ group, value: attempt === maxAttempts ? group.length : noise(group[0]) }))
                .sort((a, b) => b.value - a.value)
            const picked: Cell[][] = []
            let left = count
            for (const { group } of ranked) {
                // A group of one is the center dot.
                if (group.length > 1 && group.length <= left) {
                    picked.push(group)
                    left -= group.length
                    if (left === 0) return picked
                }
            }
        }
        throw new Error('Invalid supporter emblem group sizes')
    }

    const lit = pick(groups, LIT_DOTS)
    // Five mirrored groups of 12 cannot make 18 accents. Each rotation adds
    // a pair, so splitting one group by parity preserves sixfold symmetry.
    if (lit.every((group) => group.length === 12)) {
        const pairs = lit.pop()!
        lit.push(
            pairs.filter((_, i) => i % 2 === 0),
            pairs.filter((_, i) => i % 2 === 1),
        )
    }
    const accents = pick(lit, ACCENT_DOTS)
    return {
        hue,
        dots: pathOf(lit.filter((group) => !accents.includes(group)).flat()),
        accents: pathOf(accents.flat()),
    }
}

/** How many emblems one frame may draw, so a long list never holds up scrolling */
const DRAWS_PER_FRAME = 32

/**
 * Runs `draw` for each watched element once it comes near the visible part of its
 * scroll container, a few in each frame.
 */
export function createDrawQueue(scrollerSelector: string) {
    const waiting = new Map<Element, () => void>()
    const due = new Set<() => void>()
    let observer: IntersectionObserver | null = null
    let frame = 0

    const pump = () => {
        frame = 0
        let count = 0
        for (const draw of due) {
            due.delete(draw)
            draw()
            if (++count === DRAWS_PER_FRAME) {
                break
            }
        }
        if (due.size > 0) {
            frame = requestAnimationFrame(pump)
        }
    }

    const onIntersect = (entries: IntersectionObserverEntry[]) => {
        for (const entry of entries) {
            const draw = waiting.get(entry.target)
            if (entry.isIntersecting && draw) {
                waiting.delete(entry.target)
                observer?.unobserve(entry.target)
                due.add(draw)
            }
        }
        if (due.size > 0 && !frame) {
            frame = requestAnimationFrame(pump)
        }
    }

    return {
        watch(element: Element, draw: () => void) {
            // rootMargin only reaches past the edge of a scroll container that is the root itself
            observer ??= new IntersectionObserver(onIntersect, {
                root: element.closest(scrollerSelector),
                rootMargin: '600px 0px',
            })
            waiting.set(element, draw)
            observer.observe(element)
            return () => {
                waiting.delete(element)
                due.delete(draw)
                observer?.unobserve(element)
            }
        },
        stop() {
            observer?.disconnect()
            cancelAnimationFrame(frame)
            waiting.clear()
            due.clear()
        },
    }
}

export type DrawQueue = ReturnType<typeof createDrawQueue>
