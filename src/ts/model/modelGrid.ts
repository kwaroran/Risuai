import type { Database } from "../storage/database.svelte"
import { guessTokenizerFromModelId } from './tokenizerGuess'
import { LLMFlags, type LLMModel, type LLMTokenizer } from './types'

/** Normalized model item for the generic ModelGrid component */
export type ModelGridItem = {
    id: string
    displayName: string
    providerName: string
    description: string
    context_length: number
    /** Used for price-sort; use Infinity when price is unknown */
    sortPrice: number
    /** Price rows to display on the card, e.g. [{label:'In', value:'$1.00'}] */
    prices: { label: string; value: string }[]
    /** What the list reports about the model itself, used when it is picked */
    meta?: ModelGridMeta
}

/** Per-model details from a model list, used in place of the provider's fixed model entry */
export type ModelGridMeta = {
    /** Whether the model takes images; undefined when the list does not say */
    imageInput?: boolean
    /** undefined when no bundled tokenizer fits the model */
    tokenizer?: LLMTokenizer
}

/** The meta of the model last picked from a list, kept with that model's id */
export type ModelGridStoredMeta = ModelGridMeta & { model: string }

/** Pinned/special entries shown above the main list, unaffected by search/sort */
export type ModelGridPinnedItem = {
    id: string
    displayName: string
    providerName: string
}

export type ModelGridInputMode = 'list' | 'manual'

/** Database keys whose type is exactly V, so writes through a union of keys stay typed as V */
type DBKeyOf<V> = { [K in keyof Database]: [Database[K]] extends [V] ? ([V] extends [Database[K]] ? K : never) : never }[keyof Database]

/** aiModel ids of the providers whose model is picked from a list. Spelled out, since the Database type uses it. */
export type ModelGridSourceId = 'openrouter' | 'nanogpt' | 'ollama-cloud'

/** Database field holding the request model id of each list provider */
export const modelGridModelKeys = {
    openrouter: 'openrouterRequestModel',
    nanogpt: 'nanogptRequestModel',
    'ollama-cloud': 'ollamaCloudModel',
} as const satisfies Record<ModelGridSourceId, DBKeyOf<string>>

export function isModelGridSourceId(id: string): id is ModelGridSourceId {
    return Object.hasOwn(modelGridModelKeys, id)
}

/**
 * Applies the stored list meta to a list provider's model entry, but only while
 * it still belongs to the configured model, since presets can change the model.
 * Without it the tokenizer is guessed from the model id.
 */
export function applyModelGridMeta(model: LLMModel, modelId: string, stored: ModelGridStoredMeta | undefined): void {
    const meta = stored?.model === modelId ? stored : undefined
    if (meta?.imageInput !== undefined) {
        model.flags = model.flags.filter((flag) => flag !== LLMFlags.hasImageInput)
        if (meta.imageInput) model.flags.push(LLMFlags.hasImageInput)
    }
    model.tokenizer = meta?.tokenizer ?? guessTokenizerFromModelId(modelId) ?? model.tokenizer
}

/** Builds what to store for a picked model; null when the list has nothing to add */
export function toModelGridStoredMeta(modelId: string, meta: ModelGridMeta | undefined): ModelGridStoredMeta | null {
    if (meta?.imageInput === undefined && meta?.tokenizer === undefined) return null
    return { model: modelId, ...meta }
}

/** Describes a provider whose models are picked from a fetched list (OpenRouter-like) */
export type ModelGridSource = {
    /** Provider name shown in the picker header, e.g. 'OpenRouter' */
    label: string
    /** Every value that changes the fetched list (API key, endpoint flags...). Read reactively. */
    cacheKey: () => string
    fetchItems: () => Promise<ModelGridItem[]>
    /** Database field holding the request model id */
    modelKey: DBKeyOf<string>
    /** Database field holding the display name of the selected model ('' when typed manually) */
    nameKey: DBKeyOf<string>
    inputModeKey: DBKeyOf<ModelGridInputMode>
    pinnedItems?: ModelGridPinnedItem[]
    showSubBadge?: () => boolean
    /** Called after the model is changed by either the grid or the manual input */
    onModelChange?: () => void
}

/** Formats a per-1M-token USD price. undefined means the price is not available. */
export function formatPrice1M(price: number | undefined): string | null {
    if (price === undefined) return null
    if (price === 0) return 'Free'
    return `$${price.toFixed(2)}`
}

export function buildPriceRows(pairs: [label: string, price: number | undefined][]): ModelGridItem['prices'] {
    const rows: ModelGridItem['prices'] = []
    for (const [label, price] of pairs) {
        const value = formatPrice1M(price)
        if (value !== null) rows.push({ label, value })
    }
    return rows
}

const MODEL_GRID_CACHE_TTL = 10 * 60 * 1000
const MODEL_GRID_CACHE_LIMIT = 8

type ModelGridCacheEntry = {
    at: number
    promise: Promise<ModelGridItem[]>
    /** Set once the request resolves with a non-empty list */
    items?: ModelGridItem[]
    /** Evicts the entry when its TTL ends; cleared if the entry leaves the cache sooner */
    timer?: ReturnType<typeof setTimeout>
}

const modelGridCache = new Map<string, ModelGridCacheEntry>()

function getFreshEntry(cacheId: string): ModelGridCacheEntry | undefined {
    const entry = modelGridCache.get(cacheId)
    if (entry && Date.now() - entry.at >= MODEL_GRID_CACHE_TTL) {
        evict(cacheId, entry)
        return undefined
    }
    return entry
}

/** True while a fresh request for cacheId is cached, finished or still in flight */
export function hasModelGridCache(cacheId: string): boolean {
    return getFreshEntry(cacheId) !== undefined
}

/** The cached list for cacheId, available synchronously once its request has finished */
export function getCachedModelGridItems(cacheId: string): ModelGridItem[] | undefined {
    return getFreshEntry(cacheId)?.items
}

/**
 * Loads model items through a shared cache. In-flight requests are shared;
 * empty or failed results are evicted so a corrected API key can retry.
 * Keeps at most MODEL_GRID_CACHE_LIMIT lists, and releases each one after
 * the TTL so replaced API keys are not held for the page's lifetime.
 */
export function loadModelGridItems(cacheId: string, fetcher: () => Promise<ModelGridItem[]>): Promise<ModelGridItem[]> {
    const cached = getFreshEntry(cacheId)
    if (cached) return cached.promise

    const entry = { at: Date.now() } as ModelGridCacheEntry
    // Call the fetcher inside the executor so a synchronous throw also ends up as a rejection
    entry.promise = new Promise<ModelGridItem[]>((resolve) => resolve(fetcher())).then((items) => {
        if (items.length === 0) evict(cacheId, entry)
        else entry.items = items
        return items
    }, (error) => {
        evict(cacheId, entry)
        throw error
    })
    modelGridCache.set(cacheId, entry)
    entry.timer = setTimeout(() => evict(cacheId, entry), MODEL_GRID_CACHE_TTL)

    for (const [oldId, oldEntry] of modelGridCache) {
        if (modelGridCache.size <= MODEL_GRID_CACHE_LIMIT) break
        evict(oldId, oldEntry)
    }
    return entry.promise
}

/** Removes entry and its TTL timer, unless a newer entry has replaced it */
function evict(cacheId: string, entry: ModelGridCacheEntry) {
    if (modelGridCache.get(cacheId) !== entry) return
    clearTimeout(entry.timer)
    modelGridCache.delete(cacheId)
}
