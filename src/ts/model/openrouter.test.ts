import { afterEach, expect, it, vi } from 'vitest'
import { getFreeOpenRouterModels, getOpenRouterModels } from './openrouter'

vi.mock('../storage/database.svelte', () => ({ getDatabase: () => ({ openrouterKey: 'fixture-key' }) }))
afterEach(() => vi.unstubAllGlobals())

it('filters retired MiniMax text choices while preserving gateway metadata and nontext models', async () => {
    const model = (id: string, outputs = ['text']) => ({
        id, name: id, architecture: { output_modalities: outputs }, context_length: 123456,
        pricing: { prompt: '0.000001', completion: '0.000002', input_cache_read: '0.0000001' },
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ data: [
        model('minimax/minimax-m2.7'), model('minimax/minimax-m3'), model('minimax/minimax-m4'),
        { ...model('minimax/minimax-m3.1-flash:free'), pricing: { prompt: '0', completion: '0' } },
        model('minimax/image-fixture', ['image']), model('other/text-fixture'),
    ] }) }))
    const models = await getOpenRouterModels()
    expect(models.map(model => model.id)).toEqual([
        'minimax/minimax-m3.1-flash:free', 'minimax/minimax-m3', 'minimax/minimax-m4', 'minimax/image-fixture', 'other/text-fixture',
    ])
    expect(models[0]).toMatchObject({ context_length: 123456, promptPrice1M: 0, completionPrice1M: 0 })
    expect(models[1]).toMatchObject({ context_length: 123456, promptPrice1M: 1, completionPrice1M: 2 })
    expect(models[1].cacheReadPrice1M).toBeCloseTo(0.1)
})

it('uses the advertised M4 metadata and keeps the free shortcut on a free route', async () => {
    const m4 = {
        id: 'minimax/minimax-m4', name: 'MiniMax: MiniMax M4', context_length: 900000,
        architecture: { output_modalities: ['text'] },
        pricing: { prompt: '0.000002', completion: '0.000007', input_cache_read: '0.0000005' },
    }
    const free = {
        ...m4, id: 'minimax/minimax-m3.1-flash:free', name: 'MiniMax: Flash', context_length: 32000,
        pricing: { prompt: '0', completion: '0' },
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ data: [m4, free] }) }))
    const models = await getOpenRouterModels()
    expect(models.find(model => model.id === m4.id)).toMatchObject({
        cleanName: 'MiniMax M4', context_length: 900000, promptPrice1M: 2,
        completionPrice1M: 7, cacheReadPrice1M: 0.5,
    })
    expect(await getFreeOpenRouterModels()).toBe(free.id)
})
