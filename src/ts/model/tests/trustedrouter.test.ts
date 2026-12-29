import { afterEach, describe, expect, test, vi } from 'vitest'

vi.mock('../../storage/database.svelte', () => ({
    getDatabase: () => ({ openrouterKey: '' }),
}))

import { getTrustedRouterModels } from '../trustedrouter'

const model = (id: string, name: string, prompt: string, completion: string, output = ['text']) => ({
    id,
    name,
    description: '',
    context_length: 1_000_000,
    architecture: { output_modalities: output },
    pricing: { prompt, completion },
})

describe('getTrustedRouterModels', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    test('lists text models from the public endpoint, cheapest first', async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({
            data: [
                model('anthropic/claude-sonnet-5.6', 'Anthropic: Claude Sonnet 5.6', '0.000002', '0.00001'),
                model('openai/gpt-image-1', 'OpenAI: GPT Image 1', '0.000005', '0.00004', ['image']),
                model('deepseek/deepseek-v4-flash', 'DeepSeek: DeepSeek V4 Flash 0423', '0.0000001', '0.0000002'),
            ],
        })))
        vi.stubGlobal('fetch', fetchMock)

        const items = await getTrustedRouterModels()

        expect(fetchMock).toHaveBeenCalledWith('https://api.trustedrouter.com/v1/models')
        expect(items.map((item) => item.id)).toEqual(['deepseek/deepseek-v4-flash', 'anthropic/claude-sonnet-5.6'])
        expect(items[1]).toMatchObject({
            displayName: 'Claude Sonnet 5.6',
            providerName: 'Anthropic',
            prices: [{ label: 'In', value: '$2.00' }, { label: 'Out', value: '$10.00' }],
        })
    })

    test('returns an empty list when the request fails', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
        expect(await getTrustedRouterModels()).toEqual([])
    })
})
