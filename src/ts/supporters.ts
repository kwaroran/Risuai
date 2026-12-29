import shuffle from 'lodash/shuffle'

export const SUPPORTER_LIST_URL = 'https://sv.risuai.xyz/patreon/list'

/** Highest first, the order they are listed in */
export const SUPPORTER_TIERS = ['V', 'IV', 'III', 'II', 'I'] as const

export type SupporterTier = (typeof SUPPORTER_TIERS)[number]

export interface Supporter {
    /** Position in SupporterList.people; names repeat, so they cannot identify anyone */
    id: number
    name: string
    tier: SupporterTier
    searchKey: string
}

export interface SupporterList {
    /** Everyone who shows a name */
    people: Supporter[]
    /** Head count of each tier, anonymous supporters included */
    counts: Record<SupporterTier, number>
    total: number
}

export interface SupporterOrder {
    /** By tier, in random order within each tier */
    all: Supporter[]
    byTier: Record<SupporterTier, Supporter[]>
    /** Random people from all tiers, no name twice */
    wall: Supporter[]
}

export function getSupporterTier(amount: number): SupporterTier {
    if (amount >= 50) return 'V'
    if (amount >= 20) return 'IV'
    if (amount >= 10) return 'III'
    if (amount >= 5) return 'II'
    return 'I'
}

/** Searching ignores case, spaces and full-width forms */
export function toSearchKey(text: string): string {
    return text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

export function parseSupporters(entries: { amount: number; name: string }[]): SupporterList {
    const people: Supporter[] = []
    const counts: SupporterList['counts'] = { V: 0, IV: 0, III: 0, II: 0, I: 0 }
    for (const entry of entries) {
        const tier = getSupporterTier(entry.amount)
        counts[tier]++
        // a supporter without a name is only counted
        const name = (entry.name ?? '').trim()
        if (name) {
            people.push({ id: people.length, name, tier, searchKey: toSearchKey(name) })
        }
    }
    return { people, counts, total: entries.length }
}

export async function fetchSupporters(): Promise<SupporterList> {
    const response = await fetch(SUPPORTER_LIST_URL)
    if (!response.ok) {
        throw new Error(`Supporter list request failed with status ${response.status}`)
    }
    return parseSupporters(await response.json())
}

/** Deals a new order, so that no name keeps the best place */
export function shuffleSupporters(list: SupporterList, wallSize: number): SupporterOrder {
    const byTier: SupporterOrder['byTier'] = { V: [], IV: [], III: [], II: [], I: [] }
    const wall = new Map<string, Supporter>()
    for (const person of shuffle(list.people)) {
        byTier[person.tier].push(person)
        if (wall.size < wallSize && !wall.has(person.name)) {
            wall.set(person.name, person)
        }
    }
    return {
        all: SUPPORTER_TIERS.flatMap((tier) => byTier[tier]),
        byTier,
        wall: [...wall.values()],
    }
}
