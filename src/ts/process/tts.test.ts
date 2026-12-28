import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../alert', () => ({ alertError: vi.fn() }))
vi.mock('../storage/database.svelte', () => ({
    getCurrentCharacter: vi.fn(),
    getDatabase: () => ({ voicevoxUrl: 'http://127.0.0.1:50021' }),
}))
vi.mock('../translator/translator', () => ({
    // The translator output is whatever the translation model returned.
    translateVox: vi.fn(async (text: string) => text),
    runTranslator: vi.fn(),
}))
vi.mock('../globalApi.svelte', () => ({ globalFetch: vi.fn(), loadAsset: vi.fn() }))
vi.mock('src/lang', () => ({ language: {} }))
vi.mock('../util', () => ({ sleep: vi.fn() }))
vi.mock('./transformers', () => ({ runVITS: vi.fn() }))
vi.mock('./ttsHooks', () => ({
    getTTSPreprocessors: () => [],
    getTTSPostprocessors: () => [],
    runHookPipeline: async (_hooks: unknown, ctx: unknown) => ({ skip: false, ctx }),
}))

import { sayTTS } from './tts'

describe('sayTTS VOICEVOX', () => {
    const fetchMock = vi.fn()

    beforeEach(() => {
        fetchMock.mockReset()
        // A non-200 audio_query reply ends the flow right after the request is built.
        fetchMock.mockResolvedValue({ status: 500 })
        vi.stubGlobal('fetch', fetchMock)
    })

    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('percent-encodes reserved characters in the audio_query text parameter', async () => {
        // "&" and "#" would otherwise end the text parameter and VOICEVOX would
        // synthesize only the part before them.
        const text = '売上は100%増、R&D部門 #1 は 1+1=2 です'
        await sayTTS({ ttsMode: 'VOICEVOX', ttsSpeech: '1', chaId: 'c1' } as any, text)

        expect(fetchMock).toHaveBeenCalledTimes(1)
        const url = new URL(fetchMock.mock.calls[0][0] as string)
        expect(url.searchParams.get('text')).toBe(text)
        expect(url.searchParams.get('speaker')).toBe('1')
    })
})
