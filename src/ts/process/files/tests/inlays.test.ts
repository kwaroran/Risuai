import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { getDatabase } from 'src/ts/storage/database.svelte'
import { getImageType } from 'src/ts/media'
import type { InlayAsset } from '../inlays'
import {
    createInlayFromData,
    getInlayAsset,
    getInlayAssetBlob,
    listInlayAssets,
    postInlayAsset,
    removeInlayAsset,
    saveInlayedSignature,
    setInlayAsset,
    writeInlayImage,
} from '../inlays'

//#region module mocks

// happy-dom canvas getContext returns null
const fakeCtx: {
    drawImage: ReturnType<typeof vi.fn>
    getImageData?: ReturnType<typeof vi.fn>
    putImageData?: ReturnType<typeof vi.fn>
} = {
    drawImage: vi.fn(),
}
let toBlobHandler: (cb: BlobCallback, type?: string, quality?: number) => void = (cb) => {
    cb(new Blob(['fake-png'], { type: 'image/png' }))
}
const toBlobSpy = vi.fn((cb: BlobCallback, type?: string, quality?: number) => {
    toBlobHandler(cb, type, quality)
})
const origCreateElement = document.createElement.bind(document)
vi.spyOn(document, 'createElement').mockImplementation((tag: string, options?: any) => {
    const el = origCreateElement(tag, options)
    if (tag === 'canvas') {
        ;(el as HTMLCanvasElement).getContext = (() => fakeCtx) as any
        ;(el as HTMLCanvasElement).toBlob = toBlobSpy as any
    }
    return el
})

const store = new Map<string, unknown>()

vi.mock('localforage', () => ({
    default: {
        createInstance: () => ({
            getItem: vi.fn(async (key: string) => store.get(key) ?? null),
            setItem: vi.fn(async (key: string, value: unknown) => {
                store.set(key, value)
            }),
            removeItem: vi.fn(async (key: string) => {
                store.delete(key)
            }),
            iterate: vi.fn(async (cb: (value: unknown, key: string) => void) => {
                for (const [key, value] of store) {
                    cb(value, key)
                }
            }),
        }),
    },
}))

vi.mock('uuid', () => ({
    v4: vi.fn(() => 'test-uuid-1234'),
}))

vi.mock(import('src/ts/media'), () => ({
    getImageType: vi.fn(),
}))

vi.mock(import('src/ts/model/modellist'), () => ({
    getModelInfo: vi.fn(),
}))

vi.mock(import('src/ts/storage/database.svelte'), () => ({
    getDatabase: vi.fn(),
}))

vi.mock(
    import('src/ts/util'),
    () =>
        ({
            asBuffer: (arr: Uint8Array) => arr,
        }) as typeof import('src/ts/util'),
)

//#endregion

const supportedAudioExts = ['wav', 'mp3', 'ogg', 'flac'] as const
const supportedVideoExts = ['webm', 'mp4', 'mkv'] as const
const supportedImageExts = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'] as const
const allSupportedExts = [...supportedAudioExts, ...supportedVideoExts, ...supportedImageExts]

function makeImage(w: number, h: number): HTMLImageElement {
    const img = new Image()
    Object.defineProperty(img, 'width', { get: () => w })
    Object.defineProperty(img, 'height', { get: () => h })
    Object.defineProperty(img, 'onload', {
        set(fn: () => void) {
            fn?.()
        },
        get() {
            return null
        },
    })
    return img
}

beforeEach(() => {
    vi.clearAllMocks()
    store.clear()
    vi.mocked(getDatabase).mockReturnValue(undefined as any)
    delete fakeCtx.getImageData
    delete fakeCtx.putImageData
    toBlobHandler = (cb) => {
        cb(new Blob(['fake-png'], { type: 'image/png' }))
    }
})

describe('setInlayAsset', () => {
    test('stores an asset in the storage', async () => {
        const asset: InlayAsset = {
            data: new Blob(['hello'], { type: 'text/plain' }),
            ext: 'png',
            height: 100,
            width: 100,
            name: 'test.png',
            type: 'image',
        }

        await setInlayAsset('asset-1', asset)

        expect(store.get('asset-1')).toBe(asset)
    })

    test('overwrites an existing asset with the same id', async () => {
        const first: InlayAsset = {
            data: new Blob(['a']),
            ext: 'png',
            height: 10,
            name: 'first.png',
            type: 'image',
            width: 10,
        }
        const second: InlayAsset = {
            data: new Blob(['b']),
            ext: 'png',
            height: 20,
            name: 'second.png',
            type: 'image',
            width: 20,
        }

        await setInlayAsset('id-1', first)
        await setInlayAsset('id-1', second)

        expect(store.get('id-1') as InlayAsset).toMatchObject({
            height: 20,
            name: 'second.png',
            type: 'image',
            width: 20,
        })
    })
})

describe('getInlayAsset', () => {
    test('returns null for a non-existent id', async () => {
        const result = await getInlayAsset('does-not-exist')
        expect(result).toBeNull()
    })

    test('returns asset with base64 data URI when stored as Blob', async () => {
        const blob = new Blob(['test-data'], { type: 'text/plain' })
        const asset: InlayAsset = {
            data: blob,
            ext: 'png',
            height: 50,
            width: 50,
            name: 'blob-asset.png',
            type: 'image',
        }
        store.set('blob-id', asset)

        const result = await getInlayAsset('blob-id')

        expect(result!.data).toMatch(/^data:/)
        expect(result!.name).toBe('blob-asset.png')
    })

    test('returns asset with string data as-is when stored as string', async () => {
        const b64 = 'data:image/png;base64,aGVsbG8='
        const asset: InlayAsset = {
            data: b64,
            ext: 'png',
            height: 50,
            width: 50,
            name: 'string-asset.png',
            type: 'image',
        }
        store.set('str-id', asset)

        const result = await getInlayAsset('str-id')
        expect(result!.data).toBe(b64)
    })
})

describe('getInlayAssetBlob', () => {
    test('returns null for a non-existent id', async () => {
        const result = await getInlayAssetBlob('does-not-exist')
        expect(result).toBeNull()
    })

    test('returns Blob data when stored as Blob', async () => {
        const blob = new Blob(['binary-data'], { type: 'image/png' })
        const asset: InlayAsset = {
            data: blob,
            ext: 'png',
            height: 64,
            width: 64,
            name: 'blob.png',
            type: 'image',
        }
        store.set('blob-id', asset)

        const result = await getInlayAssetBlob('blob-id')
        expect(result!.data).toBeInstanceOf(Blob)
    })

    test('migrates string data to Blob and updates storage', async () => {
        const b64 = 'data:image/png;base64,aGVsbG8='
        const asset: InlayAsset = {
            data: b64,
            ext: 'png',
            height: 32,
            width: 32,
            name: 'legacy.png',
            type: 'image',
        }
        store.set('legacy-id', asset)

        const result = await getInlayAssetBlob('legacy-id')
        expect(result!.data).toBeInstanceOf(Blob)

        const updated = store.get('legacy-id') as InlayAsset
        expect(updated.data).toBeInstanceOf(Blob)
    })
})

describe('listInlayAssets', () => {
    test('returns empty array when no assets exist', async () => {
        const result = await listInlayAssets()
        expect(result).toEqual([])
    })

    test('returns all stored assets as [id, asset] tuples', async () => {
        const asset1: InlayAsset = {
            data: new Blob(['a']),
            ext: 'png',
            height: 10,
            width: 10,
            name: 'a.png',
            type: 'image',
        }
        const asset2: InlayAsset = {
            data: new Blob(['b']),
            ext: 'mp3',
            height: 0,
            width: 0,
            name: 'b.mp3',
            type: 'audio',
        }
        store.set('id-a', asset1)
        store.set('id-b', asset2)

        const result = await listInlayAssets()
        expect(result).toMatchObject([
            ['id-a', { name: 'a.png' }],
            ['id-b', { name: 'b.mp3' }],
        ])
    })
})

describe('removeInlayAsset', () => {
    test('does not throw when removing a non-existent id', async () => {
        await expect(removeInlayAsset('nope')).resolves.not.toThrow()
    })
})

describe('postInlayAsset', () => {
    test('stores audio asset and returns id', async () => {
        const data = new Uint8Array([0xff, 0xfb, 0x90, 0x00])
        const result = await postInlayAsset({
            name: 'clip.mp3',
            data,
        })
        expect(result).toBe('test-uuid-1234')

        const stored = store.get('test-uuid-1234') as InlayAsset
        expect(stored).toMatchObject({
            created: expect.any(Number),
            data: expect.any(Blob),
            ext: 'mp3',
            name: 'clip.mp3',
            type: 'audio',
        })
    })

    test('stores video asset and returns id', async () => {
        const data = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])
        const result = await postInlayAsset({
            name: 'video.webm',
            data,
        })
        expect(result).toBe('test-uuid-1234')

        const stored = store.get('test-uuid-1234') as InlayAsset
        expect(stored).toMatchObject({
            created: expect.any(Number),
            data: expect.any(Blob),
            ext: 'webm',
            name: 'video.webm',
            type: 'video',
        })
    })

    test('returns null for any unsupported extension', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.string({ minLength: 1, maxLength: 10 }).filter((ext) => !allSupportedExts.includes(ext.toLowerCase() as any)),
                async (ext) => {
                    store.clear()
                    const result = await postInlayAsset({
                        name: `file.${ext}`,
                        data: new Uint8Array([0x00]),
                    })
                    expect(result).toBeNull()
                },
            ),
        )
    })

    test('routes audio extensions to audio type', async () => {
        await fc.assert(
            fc.asyncProperty(fc.constantFrom(...supportedAudioExts), async (ext) => {
                store.clear()
                const result = await postInlayAsset({
                    name: `sound.${ext}`,
                    data: new Uint8Array([0x00]),
                })
                expect(result).not.toBeNull()

                const stored = store.get(result!) as InlayAsset
                expect(stored).toMatchObject({
                    created: expect.any(Number),
                    ext,
                    name: `sound.${ext}`,
                    type: 'audio',
                })
            }),
        )
    })

    test('routes video extensions to video type', async () => {
        await fc.assert(
            fc.asyncProperty(fc.constantFrom(...supportedVideoExts), async (ext) => {
                store.clear()
                const result = await postInlayAsset({
                    name: `clip.${ext}`,
                    data: new Uint8Array([0x00]),
                })
                expect(result).not.toBeNull()

                const stored = store.get(result!) as InlayAsset
                expect(stored).toMatchObject({
                    created: expect.any(Number),
                    name: `clip.${ext}`,
                    ext,
                    type: 'video',
                })
            }),
        )
    })
})

describe('writeInlayImage', () => {
    test('stores image asset with correct metadata and returns id', async () => {
        const imgObj = makeImage(200, 100)

        const result = await writeInlayImage(imgObj, {
            name: 'photo.jpg',
            ext: 'jpg',
            id: 'custom-id',
        })

        expect(result).toBe('custom-id')

        const stored = store.get('custom-id') as InlayAsset
        expect(stored).toMatchObject({
            created: expect.any(Number),
            data: expect.any(Blob),
            ext: 'png',
            height: 100,
            name: 'photo.jpg',
            type: 'image',
            width: 200,
        })
    })

    test('generates uuid when no id is provided', async () => {
        const imgObj = makeImage(50, 50)

        const result = await writeInlayImage(imgObj)
        expect(result).toBe('test-uuid-1234')

        const stored = store.get('test-uuid-1234') as InlayAsset
        expect(stored.created).toEqual(expect.any(Number))
        expect(stored.name).toBe('test-uuid-1234')
    })

    test('encodes WebP with selected quality preset and flattens NAI alpha=254 pixels', async () => {
        vi.mocked(getDatabase).mockReturnValue({
            inlayImageFormat: 'webp',
            inlayImageQuality: 'high',
            inlayPreserveMetadata: false,
        } as any)

        const pixels = new Uint8ClampedArray([
            10, 20, 30, 254,
            40, 50, 60, 255,
        ])
        fakeCtx.getImageData = vi.fn(() => ({ data: pixels }))
        fakeCtx.putImageData = vi.fn()
        toBlobHandler = (cb, type) => {
            cb(new Blob(['fake-webp'], { type: type ?? 'image/png' }))
        }

        const imgObj = makeImage(2, 1)
        await writeInlayImage(imgObj, { id: 'webp-id' })

        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Function), 'image/webp', 0.92)
        expect(fakeCtx.putImageData).toHaveBeenCalledTimes(1)
        expect(pixels[3]).toBe(255)
        expect(pixels[7]).toBe(255)

        const stored = store.get('webp-id') as InlayAsset
        expect(stored.ext).toBe('webp')
        expect((stored.data as Blob).type).toBe('image/webp')
    })

    test('falls back from WebP to JPEG for opaque images when browser lacks WebP encoding', async () => {
        vi.mocked(getDatabase).mockReturnValue({
            inlayImageFormat: 'webp',
            inlayImageQuality: 'balanced',
            inlayPreserveMetadata: false,
        } as any)

        fakeCtx.getImageData = vi.fn(() => ({
            data: new Uint8ClampedArray([10, 20, 30, 255]),
        }))
        toBlobHandler = (cb, type) => {
            // Simulate Safari/WebKit returning image/png when image/webp is requested
            if (type === 'image/webp') {
                cb(new Blob(['fallback-png'], { type: 'image/png' }))
            } else {
                cb(new Blob(['fake-jpeg'], { type: type ?? 'image/png' }))
            }
        }

        const imgObj = makeImage(1, 1)
        await writeInlayImage(imgObj, { id: 'fallback-jpeg' })

        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Function), 'image/webp', 0.85)
        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.85)
        const stored = store.get('fallback-jpeg') as InlayAsset
        expect(stored.ext).toBe('jpeg')
    })

    test('keeps PNG when JPEG is selected but image has real transparency (alpha < 254)', async () => {
        vi.mocked(getDatabase).mockReturnValue({
            inlayImageFormat: 'jpeg',
            inlayImageQuality: 'low',
            inlayPreserveMetadata: false,
        } as any)

        fakeCtx.getImageData = vi.fn(() => ({
            data: new Uint8ClampedArray([10, 20, 30, 0]),
        }))
        toBlobHandler = (cb, type) => {
            cb(new Blob(['fake'], { type: type ?? 'image/png' }))
        }

        const imgObj = makeImage(1, 1)
        await writeInlayImage(imgObj, { id: 'transparent-png' })

        expect(toBlobSpy).toHaveBeenCalledTimes(1)
        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Function), 'image/png')
        const stored = store.get('transparent-png') as InlayAsset
        expect(stored.ext).toBe('png')
    })

    test('output pixels never exceed 1024 * 1024', async () => {
        await fc.assert(
            fc.asyncProperty(fc.integer({ min: 1, max: 10000 }), fc.integer({ min: 1, max: 10000 }), async (w, h) => {
                store.clear()
                const img = makeImage(w, h)
                await writeInlayImage(img, { id: 'prop-img' })
                const stored = store.get('prop-img') as InlayAsset

                expect(stored.width * stored.height).toBeLessThanOrEqual(1024 * 1024)
                expect(stored.width).toBeGreaterThan(0)
                expect(stored.height).toBeGreaterThan(0)
            }),
        )
    })

    test('preserves aspect ratio when downscaling', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.integer({ min: 1025, max: 10000 }),
                fc.integer({ min: 1025, max: 10000 }),
                async (w, h) => {
                    store.clear()
                    const img = makeImage(w, h)
                    await writeInlayImage(img, { id: 'ratio-img' })
                    const stored = store.get('ratio-img') as InlayAsset

                    const originalRatio = w / h
                    const storedRatio = stored.width / stored.height
                    expect(Math.abs(originalRatio - storedRatio) / originalRatio).toBeLessThan(0.01)
                },
            ),
        )
    })

    test('does not resize images within pixel budget', async () => {
        await fc.assert(
            fc.asyncProperty(fc.integer({ min: 1, max: 1024 }), fc.integer({ min: 1, max: 1024 }), async (w, h) => {
                store.clear()
                const img = makeImage(w, h)
                await writeInlayImage(img, { id: 'small-img' })

                const stored = store.get('small-img') as InlayAsset
                expect(stored).toMatchObject({
                    height: h,
                    width: w,
                })
            }),
        )
    })
})

describe('createInlayFromData', () => {
    // happy-dom does not load images, so onload/onerror never fire naturally
    class FakeImage {
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        width = 200
        height = 100
        #src = ''
        get src() {
            return this.#src
        }
        set src(value: string) {
            this.#src = value
            queueMicrotask(() => {
                if (value.includes('bad-image')) this.onerror?.()
                else this.onload?.()
            })
        }
    }

    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL

    beforeEach(() => {
        vi.stubGlobal('Image', FakeImage)
        URL.createObjectURL = vi.fn(() => 'blob:fake-url')
        URL.revokeObjectURL = vi.fn()
    })

    afterEach(() => {
        vi.unstubAllGlobals()
        URL.createObjectURL = origCreateObjectURL
        URL.revokeObjectURL = origRevokeObjectURL
    })

    test('creates an image inlay from a data URI string', async () => {
        const result = await createInlayFromData('data:image/png;base64,aGVsbG8=')

        expect(result).toBe('test-uuid-1234')
        const stored = store.get('test-uuid-1234') as InlayAsset
        expect(stored).toMatchObject({
            data: expect.any(Blob),
            ext: 'png',
            name: 'test-uuid-1234',
            type: 'image',
        })
    })

    test('creates an image inlay from raw bytes and revokes the object URL', async () => {
        vi.mocked(getImageType).mockReturnValue('PNG')

        const result = await createInlayFromData(new Uint8Array([0x89, 0x50]), 'gen.png')

        expect(result).toBe('test-uuid-1234')
        expect(URL.createObjectURL).toHaveBeenCalledOnce()
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake-url')
        const stored = store.get('test-uuid-1234') as InlayAsset
        expect(stored).toMatchObject({
            name: 'gen.png',
            type: 'image',
        })
    })

    test('rejects and revokes the object URL when raw bytes cannot be decoded', async () => {
        vi.mocked(getImageType).mockReturnValue('Unknown')
        vi.mocked(URL.createObjectURL).mockReturnValue('blob:bad-image')

        await expect(createInlayFromData(new Uint8Array([0x00, 0x01]))).rejects.toThrow(
            /Failed to decode/,
        )
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:bad-image')
        expect(store.size).toBe(0)
    })

    test('rejects instead of hanging when the image cannot be decoded', async () => {
        await expect(createInlayFromData('data:bad-image')).rejects.toThrow(/Failed to decode/)
        expect(store.size).toBe(0)
    })

    test('rejects strings that are not data URIs', async () => {
        await expect(createInlayFromData('https://example.com/x.png')).rejects.toThrow(
            /must be an image data URI/,
        )
        expect(store.size).toBe(0)
    })
})

describe('set -> get round-trip', () => {
    test('preserves metadata through setInlayAsset -> getInlayAsset', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.string({ minLength: 1, maxLength: 20 }),
                fc.string({ minLength: 1, maxLength: 30 }),
                fc.string({ minLength: 1, maxLength: 5 }),
                fc.nat({ max: 5000 }),
                fc.nat({ max: 5000 }),
                async (id, name, ext, width, height) => {
                    store.clear()
                    const blob = new Blob(['data'], { type: 'application/octet-stream' })
                    const now = Date.now()
                    const asset: InlayAsset = {
                        created: now,
                        data: blob,
                        ext,
                        height,
                        width,
                        name,
                        type: 'image',
                    }

                    await setInlayAsset(id, asset)

                    const result = await getInlayAsset(id)
                    expect(result).toMatchObject({
                        created: now,
                        data: expect.any(String),
                        ext,
                        height,
                        width,
                        name,
                        type: 'image',
                    })
                },
            ),
        )
    })
})

describe('set -> remove -> get', () => {
    test('asset is always null after removal', async () => {
        await fc.assert(
            fc.asyncProperty(fc.string({ minLength: 1, maxLength: 20 }), async (id) => {
                store.clear()
                const asset: InlayAsset = {
                    data: new Blob(['x']),
                    ext: 'png',
                    height: 1,
                    width: 1,
                    name: 'tmp.png',
                    type: 'image',
                }

                await setInlayAsset(id, asset)
                expect(await getInlayAsset(id)).not.toBeNull()

                await removeInlayAsset(id)
                expect(await getInlayAsset(id)).toBeNull()
            }),
        )
    })
})

describe('saveInlayedSignature', () => {
    test('stores signature asset with created timestamp and returns id', async () => {
        const signature: Parameters<typeof saveInlayedSignature>[1] = {
            signatures: [{ type: 'text', content: 'thought' }],
            sourceFormat: 0 as Parameters<typeof saveInlayedSignature>[1]['sourceFormat'],
            source: 'gemini-2.5-pro',
        }

        const result = await saveInlayedSignature('sig-1', signature)
        expect(result).toBe('sig-1')

        const stored = store.get('sig-1') as InlayAsset
        expect(stored).toMatchObject({
            created: expect.any(Number),
            data: JSON.stringify(signature),
            ext: 'json',
            name: 'sig-1',
            type: 'signature',
        })
    })
})
