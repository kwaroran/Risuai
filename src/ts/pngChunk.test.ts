import crc32 from 'crc/crc32'
import { writable } from 'svelte/store'
import { describe, expect, test, vi } from 'vitest'
import { AppendableBuffer } from './globalApi.svelte'
import { PngChunk } from './pngChunk'

// `globalApi` pulls in the app stores, whose module-level effects expect a
// loaded database. Stub them out; `AppendableBuffer` itself has no such needs.
vi.mock(import('./storage/database.svelte'), () => ({
    getCurrentCharacter: () => ({ chatPage: 0, chats: [{}], type: 'character' }),
    getCurrentChat: () => ({}),
    getDatabase: () => ({}),
    appVer: '0.0.0',
}) as unknown as typeof import('./storage/database.svelte'))

const stores = vi.hoisted(() => {
    const resolve = (prop: string) => {
        if (prop === 'DBState') {
            return { db: { characters: [], globalChatVariables: {} } }
        }
        if (prop === 'selIdState') {
            return { selId: 0 }
        }
        return writable(0)
    }
    return { resolve }
})

vi.mock(import('./stores.svelte'), () =>
    new Proxy({}, {
        has: () => true,
        get: (_target, prop) => (typeof prop === 'symbol' ? undefined : stores.resolve(prop)),
        getOwnPropertyDescriptor: (_target, prop) => ({
            configurable: true,
            enumerable: true,
            value: typeof prop === 'symbol' ? undefined : stores.resolve(prop),
        }),
    }) as unknown as typeof import('./stores.svelte'))

const encoder = new TextEncoder()

function encodeChunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length, false)
    for (let i = 0; i < 4; i++) {
        out[4 + i] = type.charCodeAt(i)
    }
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length) as Buffer) >>> 0, false)
    return out
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function concat(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) {
        out.set(part, offset)
        offset += part.length
    }
    return out
}

function makePng(chunks: { type: string, data: Uint8Array }[]): Uint8Array {
    return concat([
        PNG_SIGNATURE,
        encodeChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
        ...chunks.map((chunk) => encodeChunk(chunk.type, chunk.data)),
        encodeChunk('IEND', new Uint8Array(0)),
    ])
}

// `readGenerator` drops tEXt chunks from the trimmed output it returns.
function makeTrimedPng(chunks: { type: string, data: Uint8Array }[]): Uint8Array {
    return makePng(chunks.filter((chunk) => chunk.type !== 'tEXt'))
}

function tEXt(key: string, value: string): { type: string, data: Uint8Array } {
    return {
        type: 'tEXt',
        data: concat([encoder.encode(key), new Uint8Array([0]), encoder.encode(value)]),
    }
}

function streamOf(data: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> {
    let offset = 0
    return new ReadableStream<Uint8Array>({
        pull(controller) {
            if (offset >= data.length) {
                controller.close()
                return
            }
            controller.enqueue(data.slice(offset, offset + chunkSize))
            offset += chunkSize
        },
    })
}

// Many small IDAT chunks, like cards exported by other platforms.
const manyIdatChunks = [
    ...Array.from({ length: 500 }, (_, i) => ({
        type: 'IDAT',
        data: new Uint8Array([i % 256, 1, 2, 3, 4, 5, 6, 7]),
    })),
    tEXt('chara', 'metadata-after-idat'),
]
const manyIdatPng = makePng(manyIdatChunks)

// A single large IDAT, which pushes the read position far enough that
// `readGenerator` starts dropping already-consumed bytes from the buffer.
const largeIdatChunks = [
    { type: 'IDAT', data: new Uint8Array(500_000).fill(7) },
    tEXt('ccv3', 'metadata-after-large-idat'),
]
const largeIdatPng = makePng(largeIdatChunks)

async function collectChunks(data: File | Uint8Array | ReadableStream<Uint8Array>) {
    const chunks: { key: string, value: string }[] = []
    let trimed: Uint8Array | null = null
    for await (const chunk of PngChunk.readGenerator(data, { returnTrimed: true })) {
        if (!chunk) {
            continue
        }
        if (chunk instanceof AppendableBuffer) {
            trimed = chunk.buffer
            continue
        }
        chunks.push(chunk)
    }
    return { chunks, trimed }
}

describe('PngChunk.readGenerator', () => {
    test('reads tEXt chunks from a Uint8Array with many IDAT chunks', async () => {
        const { chunks, trimed } = await collectChunks(manyIdatPng)

        expect(chunks).toEqual([{ key: 'chara', value: 'metadata-after-idat' }])
        expect(trimed).toEqual(makeTrimedPng(manyIdatChunks))
    })

    test('reads tEXt chunks from a stream delivered in small pieces', async () => {
        const { chunks, trimed } = await collectChunks(streamOf(manyIdatPng, 97))

        expect(chunks).toEqual([{ key: 'chara', value: 'metadata-after-idat' }])
        expect(trimed).toEqual(makeTrimedPng(manyIdatChunks))
    })

    test('reads tEXt chunks after a large IDAT trims the streamed buffer', async () => {
        const { chunks, trimed } = await collectChunks(streamOf(largeIdatPng, 8192))

        expect(chunks).toEqual([{ key: 'ccv3', value: 'metadata-after-large-idat' }])
        expect(trimed).toEqual(makeTrimedPng(largeIdatChunks))
    })

    test('slices streamed chunks that span read boundaries', async () => {
        const chunks = [
            { type: 'IDAT', data: new Uint8Array(300_000).fill(3) },
            tEXt('chara', 'crosses-deappend-boundary'),
            { type: 'IDAT', data: new Uint8Array(300_000).fill(5) },
        ]
        const png = makePng(chunks)

        const { chunks: texts, trimed } = await collectChunks(streamOf(png, 1024))

        expect(texts).toEqual([{ key: 'chara', value: 'crosses-deappend-boundary' }])
        expect(trimed).toEqual(makeTrimedPng(chunks))
    })
})
