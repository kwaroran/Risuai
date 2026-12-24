import { describe, expect, it, vi } from 'vitest'
import {
    buildImagineArtRequest,
    generateImagineArtImage,
    imagineArtStatusUrl,
    type ImagineArtFetch,
} from './imagineArtImage'

// Mocked contract tests: no live ImagineArt generation runs here.
const config = { key: 'test-key', model: 'imagineart-2.0', aspectRatio: '16:9' }
const noSleep = async () => {}

describe('imagineArtImage', () => {
    it('builds a submit request with only model and known input fields', () => {
        const { url, body } = buildImagineArtRequest('a cat on a roof', config)
        expect(url).toBe('https://api.imagine.art/v1/image/generate')
        expect(body).toEqual({
            model: 'imagineart-2.0',
            input: { prompt: 'a cat on a roof', aspect_ratio: '16:9' },
        })
    })

    it('falls back to the default model and aspect ratio', () => {
        const { body } = buildImagineArtRequest('x', { key: 'k', model: '', aspectRatio: '' })
        expect(body.model).toBe('imagineart-2.0')
        expect(body.input.aspect_ratio).toBe('1:1')
    })

    it('submits, polls, and returns the completed image URL', async () => {
        const calls: Array<[string, any]> = []
        const responses = [
            { ok: true, status: 202, data: { status: 'success', data: { id: 'gen_1', status: 'pending' } } },
            { ok: true, data: { status: 'success', data: { id: 'gen_1', status: 'processing' } } },
            {
                ok: true,
                data: {
                    status: 'success',
                    data: { id: 'gen_1', status: 'completed', images: [{ url: 'https://example.com/a.png' }] },
                },
            },
        ]
        const fetchFn: ImagineArtFetch = vi.fn(async (url, options) => {
            calls.push([url, options])
            return responses.shift()!
        })

        const image = await generateImagineArtImage('a cat', config, fetchFn, { sleep: noSleep })

        expect(image).toBe('https://example.com/a.png')
        expect(calls[0][0]).toBe('https://api.imagine.art/v1/image/generate')
        expect(calls[0][1].headers.Authorization).toBe('Bearer test-key')
        expect(calls[1][0]).toBe(imagineArtStatusUrl('gen_1'))
        expect(calls).toHaveLength(3)
    })

    it('throws when submit is rejected', async () => {
        const fetchFn: ImagineArtFetch = async () => ({
            ok: false,
            status: 401,
            data: { status: 'error', message: 'invalid key' },
        })
        await expect(generateImagineArtImage('a cat', config, fetchFn, { sleep: noSleep })).rejects.toThrow(
            'ImagineArt submit failed'
        )
    })

    it('throws when the generation fails', async () => {
        const responses = [
            { ok: true, status: 202, data: { data: { id: 'gen_2', status: 'pending' } } },
            { ok: true, data: { data: { id: 'gen_2', status: 'failed' } } },
        ]
        const fetchFn: ImagineArtFetch = async () => responses.shift()!
        await expect(generateImagineArtImage('a cat', config, fetchFn, { sleep: noSleep })).rejects.toThrow(
            'ImagineArt generation failed'
        )
    })

    it('throws on poll timeout instead of looping forever', async () => {
        const fetchFn: ImagineArtFetch = vi.fn(async (url) =>
            url.endsWith('/image/generate')
                ? { ok: true, status: 202, data: { data: { id: 'gen_3', status: 'pending' } } }
                : { ok: true, data: { data: { id: 'gen_3', status: 'processing' } } }
        )
        await expect(
            generateImagineArtImage('a cat', config, fetchFn, { sleep: noSleep, pollIntervalMs: 1000, timeoutMs: 0 })
        ).rejects.toThrow('ImagineArt generation timed out')
    })
})
