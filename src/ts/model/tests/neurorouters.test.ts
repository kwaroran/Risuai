import { afterEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    db: {
        neuroroutersKey: '',
    },
}))

vi.mock('src/ts/storage/database.svelte', () => ({
    getDatabase: () => mocks.db,
}))

import {
    getNeuroRoutersModels,
    NEUROROUTERS_MODELS_ENDPOINT,
    neuroRoutersModelSource,
    toModelGridItem,
} from '../neurorouters'

describe('neurorouters model discovery', () => {
    afterEach(() => {
        mocks.db.neuroroutersKey = ''
        vi.restoreAllMocks()
    })

    test('returns empty list without calling fetch when API key is missing', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
        mocks.db.neuroroutersKey = '   '

        await expect(getNeuroRoutersModels()).resolves.toEqual([])
        expect(fetchSpy).not.toHaveBeenCalled()
    })

    test('fetches models with bearer auth and maps pricing and provider metadata', async () => {
        mocks.db.neuroroutersKey = 'nr-test-key'
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                data: [
                    {
                        id: 'openai/gpt-4o-mini',
                        name: 'OpenAI: GPT-4o Mini',
                        context_length: 128000,
                        description: 'Fast model',
                        pricing: { prompt: '0.00000015', completion: '0.0000006' },
                    },
                    {
                        id: 'anthropic/claude-sonnet-4',
                        owned_by: 'Anthropic',
                        context_length: 200000,
                        pricing: { input: 3, output: 15 },
                    },
                    {
                        id: 'deepseek/deepseek-chat',
                        pricing: { prompt: 0, completion: 0 },
                    },
                ],
            }),
        } as Response)

        const models = await getNeuroRoutersModels()

        expect(fetchSpy).toHaveBeenCalledWith(NEUROROUTERS_MODELS_ENDPOINT, {
            headers: {
                Authorization: 'Bearer nr-test-key',
                'Content-Type': 'application/json',
            },
        })

        expect(models).toEqual([
            {
                id: 'openai/gpt-4o-mini',
                name: 'GPT-4o Mini',
                provider: 'OpenAI',
                context_length: 128000,
                description: 'Fast model',
                promptPrice1M: 0.15,
                completionPrice1M: 0.6,
            },
            {
                id: 'anthropic/claude-sonnet-4',
                name: 'anthropic/claude-sonnet-4',
                provider: 'Anthropic',
                context_length: 200000,
                description: '',
                promptPrice1M: 3,
                completionPrice1M: 15,
            },
            {
                id: 'deepseek/deepseek-chat',
                name: 'deepseek/deepseek-chat',
                provider: 'deepseek',
                context_length: 0,
                description: '',
                promptPrice1M: 0,
                completionPrice1M: 0,
            },
        ])

        expect(toModelGridItem(models[0])).toEqual({
            id: 'openai/gpt-4o-mini',
            displayName: 'GPT-4o Mini',
            providerName: 'OpenAI',
            description: 'Fast model',
            context_length: 128000,
            sortPrice: 0.15,
            prices: [
                { label: 'In', value: '$0.15' },
                { label: 'Out', value: '$0.60' },
            ],
        })
    })

    test('returns empty list on non-OK HTTP response', async () => {
        mocks.db.neuroroutersKey = 'nr-bad-key'
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: false,
            status: 401,
        } as Response)

        await expect(getNeuroRoutersModels()).resolves.toEqual([])
    })

    test('wires neuroRoutersModelSource keys and cacheKey', () => {
        mocks.db.neuroroutersKey = 'nr-key-1'
        expect(neuroRoutersModelSource.label).toBe('NeuroRouters')
        expect(neuroRoutersModelSource.cacheKey()).toBe('nr-key-1')
        expect(neuroRoutersModelSource.modelKey).toBe('neuroroutersRequestModel')
        expect(neuroRoutersModelSource.nameKey).toBe('neuroroutersRequestModelName')
        expect(neuroRoutersModelSource.inputModeKey).toBe('neuroroutersInputMode')
    })
})
