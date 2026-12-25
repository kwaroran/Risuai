import { getDatabase } from "../storage/database.svelte"
import { buildPriceRows, type ModelGridItem, type ModelGridSource } from "./modelGrid"

export const NEUROROUTERS_BASE_URL = 'https://neurorouters.com/api/v1'
export const NEUROROUTERS_CHAT_ENDPOINT = `${NEUROROUTERS_BASE_URL}/chat/completions`
export const NEUROROUTERS_MODELS_ENDPOINT = `${NEUROROUTERS_BASE_URL}/models`

export type NeuroRoutersModelInfo = {
    id: string
    name: string
    provider: string
    context_length: number
    description: string
    /** Input (prompt) price per 1M tokens in USD */
    promptPrice1M: number | undefined
    /** Output (completion) price per 1M tokens in USD */
    completionPrice1M: number | undefined
}

export async function getNeuroRoutersModels(): Promise<NeuroRoutersModelInfo[]> {
    try {
        const db = getDatabase()
        const key = db.neuroroutersKey.trim()
        if (!key) return []

        const res = await fetch(NEUROROUTERS_MODELS_ENDPOINT, {
            headers: {
                "Authorization": "Bearer " + key,
                "Content-Type": "application/json",
            },
        })
        if (!res.ok) return []

        const json = await res.json()
        const models: any[] = Array.isArray(json?.data) ? json.data : []

        return models
            .filter((m): m is Record<string, any> => typeof m?.id === 'string' && m.id.length > 0)
            .map((m) => {
                const id: string = m.id
                const rawName = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : ''
                const colonIdx = rawName.indexOf(':')
                const provider = colonIdx !== -1
                    ? rawName.slice(0, colonIdx).trim()
                    : (typeof m.owned_by === 'string' && m.owned_by.trim()
                        ? m.owned_by.trim()
                        : (id.includes('/') ? id.split('/')[0] : 'NeuroRouters'))
                const name = colonIdx !== -1
                    ? rawName.slice(colonIdx + 1).trim()
                    : (rawName || id)

                return {
                    id,
                    name,
                    provider,
                    context_length: Number(m.context_length) || 0,
                    description: typeof m.description === 'string' ? m.description : '',
                    promptPrice1M: parsePrice1M(m.pricing?.prompt ?? m.pricing?.input),
                    completionPrice1M: parsePrice1M(m.pricing?.completion ?? m.pricing?.output),
                }
            })
    } catch {
        return []
    }
}

export function toModelGridItem(m: NeuroRoutersModelInfo): ModelGridItem {
    return {
        id: m.id,
        displayName: m.name,
        providerName: m.provider,
        description: m.description,
        context_length: m.context_length,
        sortPrice: m.promptPrice1M ?? Infinity,
        prices: buildPriceRows([
            ['In', m.promptPrice1M],
            ['Out', m.completionPrice1M],
        ]),
    }
}

export const neuroRoutersModelSource: ModelGridSource = {
    label: 'NeuroRouters',
    cacheKey: () => getDatabase().neuroroutersKey,
    fetchItems: async () => (await getNeuroRoutersModels()).map(toModelGridItem),
    modelKey: 'neuroroutersRequestModel',
    nameKey: 'neuroroutersRequestModelName',
    inputModeKey: 'neuroroutersInputMode',
}

function parsePrice1M(raw: unknown): number | undefined {
    if (raw === undefined || raw === null || raw === '') return undefined
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0) return undefined
    if (n === 0) return 0
    return n < 0.001 ? n * 1_000_000 : n
}
