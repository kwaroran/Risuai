import { buildPriceRows, type ModelGridItem, type ModelGridSource } from "./modelGrid"

export const BF16_BASE_URL = 'https://api.bf16.ai/v1'
export const BF16_CHAT_ENDPOINT = `${BF16_BASE_URL}/chat/completions`
export const BF16_MODELS_ENDPOINT = `${BF16_BASE_URL}/models`
export const BF16_DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash-uncensored'

export type BF16ModelInfo = {
    id: string
    name: string
    provider: string
    context_length: number
    max_output_tokens: number
    description: string
    /** Input (prompt) price per 1M tokens in USD */
    promptPrice1M: number | undefined
    /** Output (completion) price per 1M tokens in USD */
    completionPrice1M: number | undefined
    /** Cached input price per 1M tokens in USD */
    cacheReadPrice1M: number | undefined
}

const PROVIDER_LABELS: Record<string, string> = {
    bf16: 'bf16.ai',
    deepseek: 'DeepSeek',
    kimi: 'Moonshot AI',
    moonshotai: 'Moonshot AI',
    qwen: 'Qwen',
    glm: 'Z.ai',
    'zai-org': 'Z.ai',
}

function formatProviderLabel(raw: unknown, id: string): string {
    const slug = (typeof raw === 'string' && raw.trim())
        ? raw.trim()
        : (id.includes('/') ? id.split('/')[0] : 'bf16')
    return PROVIDER_LABELS[slug.toLowerCase()] ?? slug
}

function parsePricePerTokenTo1M(raw: unknown): number | undefined {
    if (raw === undefined || raw === null || raw === '') return undefined
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0) return undefined
    return n * 1_000_000
}

function isTextOutputModel(model: any): boolean {
    const outputModalities =
        model?.output_modalities ??
        model?.modalities?.output ??
        model?.architecture?.output_modalities
    if (!Array.isArray(outputModalities)) return true
    return outputModalities.includes('text')
}

export async function getBF16Models(): Promise<BF16ModelInfo[]> {
    try {
        // Public keyless endpoint, so the live catalog loads before a key is entered
        const res = await fetch(BF16_MODELS_ENDPOINT)
        if (!res.ok) return []

        const json = await res.json()
        const models: any[] = Array.isArray(json?.data) ? json.data : []

        return models
            .filter((model) => typeof model?.id === 'string' && model.id.trim().length > 0 && isTextOutputModel(model))
            .map((model): BF16ModelInfo => {
                const id = model.id.trim()
                const name = (typeof model.name === 'string' && model.name.trim()) ? model.name.trim() : id
                const contextLength = Number(model.context_length ?? model.context_window ?? 0)
                const maxOutputTokens = Number(model.max_output_tokens ?? model.max_tokens ?? 0)
                return {
                    id,
                    name,
                    provider: formatProviderLabel(model.owned_by, id),
                    context_length: Number.isFinite(contextLength) && contextLength > 0 ? contextLength : 0,
                    max_output_tokens: Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : 0,
                    description: typeof model.description === 'string' ? model.description : '',
                    promptPrice1M: parsePricePerTokenTo1M(model.pricing?.prompt),
                    completionPrice1M: parsePricePerTokenTo1M(model.pricing?.completion),
                    cacheReadPrice1M: parsePricePerTokenTo1M(model.pricing?.input_cache_read),
                }
            })
    } catch {
        return []
    }
}

export function toModelGridItem(m: BF16ModelInfo): ModelGridItem {
    const sortPrice = (m.promptPrice1M !== undefined && m.completionPrice1M !== undefined)
        ? ((m.promptPrice1M * 3) + m.completionPrice1M) / 4
        : (m.promptPrice1M ?? Infinity)
    return {
        id: m.id,
        displayName: m.name,
        providerName: m.provider,
        description: m.description,
        context_length: m.context_length,
        sortPrice,
        prices: buildPriceRows([
            ['In', m.promptPrice1M],
            ['Out', m.completionPrice1M],
            ['Cache In', m.cacheReadPrice1M],
        ]),
    }
}

export const bf16ModelSource: ModelGridSource = {
    label: 'bf16.ai',
    cacheKey: () => '',
    fetchItems: async () => (await getBF16Models()).map(toModelGridItem),
    modelKey: 'bf16RequestModel',
    nameKey: 'bf16RequestModelName',
    inputModeKey: 'bf16InputMode',
}
