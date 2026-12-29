import { describe, expect, test, vi } from 'vitest'

vi.mock('../alert', () => ({ alertError: vi.fn() }))
vi.mock('../globalApi.svelte', () => ({ globalFetch: vi.fn(), readImage: vi.fn() }))
vi.mock('../kei/kei', () => ({ keiServerURL: '' }))
vi.mock('../storage/database.svelte', () => ({ getDatabase: vi.fn() }))
vi.mock('../stores.svelte', () => ({ CharEmotion: { set: vi.fn() } }))
vi.mock('./processzip', () => ({ processZip: vi.fn() }))
vi.mock('./request/request', () => ({ requestChatData: vi.fn() }))

import { globalFetch } from '../globalApi.svelte'
import { type character, type Database, getDatabase } from '../storage/database.svelte'
import { applyImageOrientation, generateAIImage } from './stableDiff'

describe('applyImageOrientation', () => {
  test('keeps configured dimensions without an orientation', () => {
    expect(applyImageOrientation(1024, 640)).toEqual({ height: 640, width: 1024 })
  })

  test('places the longer edge on the width for landscape', () => {
    expect(applyImageOrientation(640, 1024, 'landscape')).toEqual({ height: 640, width: 1024 })
  })

  test('places the longer edge on the height for portrait', () => {
    expect(applyImageOrientation(1024, 640, 'portrait')).toEqual({ height: 1024, width: 640 })
  })
})

describe('openai-compat request body', () => {
  test.each([
    ['omits size and quality when both are None', { size: '', quality: '' }, {}],
    ['sends only size when quality is None', { size: '1024x1024', quality: '' }, { size: '1024x1024' }],
    ['sends only quality when size is None', { size: '', quality: 'auto' }, { quality: 'auto' }],
    ['sends both when both are set', { size: '1024x1024', quality: 'auto' }, { size: '1024x1024', quality: 'auto' }],
  ])('%s', async (_name, options, expected) => {
    vi.mocked(getDatabase).mockReturnValue({
      sdProvider: 'openai-compat',
      openaiCompatImage: { url: 'https://compat.test/images', key: '', model: '', ...options },
    } as Database)
    vi.mocked(globalFetch).mockResolvedValue({ ok: true, data: { data: [{ b64_json: 'aW1n' }] }, headers: {}, status: 200 })

    const image = await generateAIImage('a cat', {} as character, '', 'inlay')

    expect(image).toBe('data:image/png;base64,aW1n')
    expect(vi.mocked(globalFetch).mock.lastCall?.[1]?.body).toEqual({
      prompt: 'a cat',
      response_format: 'b64_json',
      ...expected,
    })
  })
})
