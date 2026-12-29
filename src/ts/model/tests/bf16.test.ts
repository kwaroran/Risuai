import { afterEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    db: {
        aiModel: 'bf16',
        bf16RequestModel: 'deepseek/deepseek-v4.1-flash-uncensored',
        bf16RequestModelName: '',
    },
}))

vi.mock('src/ts/storage/database.svelte', () => ({
    getDatabase: () => mocks.db,
}))

import {
    BF16_BASE_URL,
    BF16_CHAT_ENDPOINT,
    BF16_DEFAULT_MODEL,
    BF16_MODELS_ENDPOINT,
    bf16ModelSource,
    getBF16Models,
    toModelGridItem,
} from '../bf16'
import { getGenerationModelString } from '../../process/models/modelString'

describe('bf16 model discovery', () => {
    afterEach(() => {
        mocks.db.aiModel = 'bf16'
        mocks.db.bf16RequestModel = BF16_DEFAULT_MODEL
        mocks.db.bf16RequestModelName = ''
        vi.restoreAllMocks()
    })

    test('exports canonical endpoints and default model', () => {
        expect(BF16_BASE_URL).toBe('https://api.bf16.ai/v1')
        expect(BF16_CHAT_ENDPOINT).toBe('https://api.bf16.ai/v1/chat/completions')
        expect(BF16_MODELS_ENDPOINT).toBe('https://api.bf16.ai/v1/models')
        expect(BF16_DEFAULT_MODEL).toBe('deepseek/deepseek-v4.1-flash-uncensored')
    })

    test('fetches keyless catalog and parses smart routers and concrete models', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                object: 'list',
                data: [
                    {
                        id: 'bf16/auto',
                        name: 'Smart Router (Balanced)',
                        owned_by: 'bf16',
                        context_length: 1048576,
                        max_output_tokens: 131072,
                        output_modalities: ['text'],
                    },
                    {
                        id: 'deepseek/deepseek-v4.1-flash-uncensored',
                        name: 'DeepSeek V4.1 Flash 1214 (Uncensored)',
                        owned_by: 'deepseek',
                        context_length: 1048576,
                        max_output_tokens: 131072,
                        description: 'General-purpose uncensored model.',
                        output_modalities: ['text'],
                        pricing: {
                            prompt: '0.00000014',
                            completion: '0.00000055',
                            input_cache_read: '0.000000045',
                        },
                    },
                    {
                        id: 'zai-org/glm-5.4-uncensored',
                        name: 'GLM-5.4 (Uncensored)',
                        owned_by: 'glm',
                        context_length: 1048576,
                        max_output_tokens: 131072,
                        output_modalities: ['text'],
                        pricing: {
                            prompt: '0.000002',
                            completion: '0.0000044',
                            input_cache_read: '0.00000028',
                        },
                    },
                    {
                        id: 'bf16/image-only',
                        name: 'Image Only',
                        owned_by: 'bf16',
                        output_modalities: ['image'],
                    },
                ],
            }),
        } as Response)

        const models = await getBF16Models()

        expect(fetchSpy).toHaveBeenCalledWith(BF16_MODELS_ENDPOINT)
        expect(models.map((m) => m.id)).toEqual([
            'bf16/auto',
            'deepseek/deepseek-v4.1-flash-uncensored',
            'zai-org/glm-5.4-uncensored',
        ])

        const routerItem = toModelGridItem(models[0])
        expect(routerItem).toEqual({
            id: 'bf16/auto',
            displayName: 'Smart Router (Balanced)',
            providerName: 'bf16.ai',
            description: '',
            context_length: 1048576,
            sortPrice: Infinity,
            prices: [],
        })

        const defaultItem = toModelGridItem(models[1])
        expect(defaultItem).toMatchObject({
            id: 'deepseek/deepseek-v4.1-flash-uncensored',
            displayName: 'DeepSeek V4.1 Flash 1214 (Uncensored)',
            providerName: 'DeepSeek',
            description: 'General-purpose uncensored model.',
            context_length: 1048576,
            prices: [
                { label: 'In', value: '$0.14' },
                { label: 'Out', value: '$0.55' },
                { label: 'Cache In', value: '$0.04' },
            ],
        })
        expect(defaultItem.sortPrice).toBeCloseTo((0.14 * 3 + 0.55) / 4, 6)

        const glmItem = toModelGridItem(models[2])
        expect(glmItem).toMatchObject({
            id: 'zai-org/glm-5.4-uncensored',
            displayName: 'GLM-5.4 (Uncensored)',
            providerName: 'Z.ai',
            context_length: 1048576,
            prices: [
                { label: 'In', value: '$2.00' },
                { label: 'Out', value: '$4.40' },
                { label: 'Cache In', value: '$0.28' },
            ],
        })
    })

    test('returns empty list on non-OK HTTP response', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: false,
            status: 503,
        } as Response)

        await expect(getBF16Models()).resolves.toEqual([])
    })

    test('returns empty list when fetch throws', async () => {
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'))

        await expect(getBF16Models()).resolves.toEqual([])
    })

    test('bf16ModelSource exposes expected settings keys and cache key', () => {
        expect(bf16ModelSource.label).toBe('bf16.ai')
        expect(bf16ModelSource.cacheKey()).toBe('')
        expect(bf16ModelSource.modelKey).toBe('bf16RequestModel')
        expect(bf16ModelSource.nameKey).toBe('bf16RequestModelName')
        expect(bf16ModelSource.inputModeKey).toBe('bf16InputMode')
    })

    test('formats generation model string with stored display name or model id fallback', () => {
        expect(getGenerationModelString('bf16')).toBe('bf16.ai deepseek/deepseek-v4.1-flash-uncensored')

        mocks.db.bf16RequestModelName = 'DeepSeek V4.1 Flash 1214 (Uncensored)'
        expect(getGenerationModelString('bf16')).toBe('bf16.ai DeepSeek V4.1 Flash 1214 (Uncensored)')

        mocks.db.bf16RequestModel = ''
        mocks.db.bf16RequestModelName = ''
        expect(getGenerationModelString('bf16')).toBe('bf16.ai deepseek/deepseek-v4.1-flash-uncensored')
    })
})
