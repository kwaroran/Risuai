import { describe, expect, it } from 'vitest'
import { attachFetchLogToResponse, isBinaryContentType, pipeFetchLogEntry, type FetchLogEntryLike } from './fetchLogPipe'

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder()
    return new ReadableStream<Uint8Array>({
        start(controller) {
            for (const c of chunks) {
                controller.enqueue(encoder.encode(c))
            }
            controller.close()
        }
    })
}

async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 10))
    }
}

describe('fetchLogPipe', () => {
    it('updates the original entry reference even after newer entries unshift to index 0', async () => {
        const logs: FetchLogEntryLike[] = []
        const llmEntry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        logs.unshift(llmEntry)

        let pushChunk!: (text: string) => void
        let closeStream!: () => void
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                pushChunk = (t) => controller.enqueue(encoder.encode(t))
                closeStream = () => controller.close()
            }
        })

        const callerStream = pipeFetchLogEntry(llmEntry, stream)

        // Simulate a secondary request unshifting into logs[0] while the stream is in flight
        const auxEntry: FetchLogEntryLike = { response: '{"ok":true}', success: true, status: 200 }
        logs.unshift(auxEntry)

        pushChunk('data: {"usage":{"cached_tokens":1200}}\n\n')
        closeStream()

        const callerText = await new Response(callerStream).text()
        await flushMicrotasks()

        expect(callerText).toBe('data: {"usage":{"cached_tokens":1200}}\n\n')
        expect(llmEntry.response).toBe('data: {"usage":{"cached_tokens":1200}}\n\n')
        expect(auxEntry.response).toBe('{"ok":true}')
    })

    it('records response status, success, and body on attachFetchLogToResponse without altering caller body', async () => {
        const entry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const res = new Response(streamFromChunks(['{"choices":[],"usage":{"prompt_tokens":100}}']), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        })

        const wrapped = attachFetchLogToResponse(entry, res)
        const callerText = await wrapped.text()
        await flushMicrotasks()

        expect(callerText).toBe('{"choices":[],"usage":{"prompt_tokens":100}}')
        expect(entry.status).toBe(200)
        expect(entry.success).toBe(true)
        expect(entry.response).toBe('{"choices":[],"usage":{"prompt_tokens":100}}')
    })

    it('truncates log capture cleanly at maxBytes while delivering the full stream to the caller', async () => {
        const entry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const payload = 'A'.repeat(200)
        const res = new Response(streamFromChunks([payload.slice(0, 80), payload.slice(80)]), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
        })

        const wrapped = attachFetchLogToResponse(entry, res, 100)
        const callerText = await wrapped.text()
        await flushMicrotasks()

        expect(callerText).toBe(payload)
        expect(entry.response).toContain('A'.repeat(100))
        expect(entry.response).toContain('truncated after 100 bytes')
    })

    it('skips teeing binary content types and marks entry as [Binary Response]', async () => {
        expect(isBinaryContentType('image/png; charset=binary')).toBe(true)
        expect(isBinaryContentType('audio/mpeg')).toBe(true)
        expect(isBinaryContentType('application/json; charset=utf-8')).toBe(false)

        const entry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const res = new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { 'content-type': 'image/png' },
        })

        const wrapped = attachFetchLogToResponse(entry, res)
        expect(wrapped).toBe(res)
        expect(entry.response).toBe('[Binary Response]')
        expect(entry.status).toBe(200)
    })

    it('handles HTTP 204 bodyless responses without throwing', () => {
        const entry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const res = new Response(null, { status: 204 })

        const wrapped = attachFetchLogToResponse(entry, res)
        expect(wrapped).toBe(res)
        expect(entry.status).toBe(204)
        expect(entry.success).toBe(true)
        expect(entry.response).toBe('')
    })

    it('swallows log-branch stream errors without unhandled rejection', async () => {
        const entry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const encoder = new TextEncoder()
        let errorStream!: (err: Error) => void
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(encoder.encode('partial'))
                errorStream = (err) => controller.error(err)
            }
        })

        const callerStream = pipeFetchLogEntry(entry, stream)
        const callerReader = callerStream.getReader()
        const firstChunk = await callerReader.read()
        expect(new TextDecoder().decode(firstChunk.value)).toBe('partial')
        await flushMicrotasks()

        errorStream(new Error('network reset'))
        await expect(callerReader.read()).rejects.toThrow('network reset')
        await flushMicrotasks()

        expect(entry.response).toBe('partial')
    })

    it('cancels the underlying stream immediately on consumer cancel without eager pulling', async () => {
        const entry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const encoder = new TextEncoder()
        let pulls = 0
        let cancelledReason: unknown = null
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulls += 1
                controller.enqueue(encoder.encode(`chunk-${pulls}`))
            },
            cancel(reason) {
                cancelledReason = reason
            }
        }, { highWaterMark: 0 })

        const callerStream = pipeFetchLogEntry(entry, stream)
        await flushMicrotasks()
        expect(pulls).toBe(0)

        const callerReader = callerStream.getReader()
        const first = await callerReader.read()
        expect(new TextDecoder().decode(first.value)).toBe('chunk-1')

        await callerReader.cancel('user-abort')
        expect(cancelledReason).toBe('user-abort')
        expect(entry.response).toBe('chunk-1')
    })

    it('returns original response safely when body is locked or status is outside 200..599', () => {
        const lockedEntry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const lockedRes = new Response(streamFromChunks(['hello']), {
            status: 200,
            headers: { 'content-type': 'text/plain' },
        })
        const reader = lockedRes.body!.getReader()
        expect(attachFetchLogToResponse(lockedEntry, lockedRes)).toBe(lockedRes)
        reader.releaseLock()

        const statusZeroEntry: FetchLogEntryLike = { response: 'Streamed Fetch', success: true }
        const fakeZeroRes = {
            status: 0,
            ok: false,
            statusText: '',
            headers: new Headers({ 'content-type': 'text/plain' }),
            body: streamFromChunks(['err']),
        } as unknown as Response
        expect(attachFetchLogToResponse(statusZeroEntry, fakeZeroRes)).toBe(fakeZeroRes)
        expect(statusZeroEntry.status).toBe(0)
        expect(statusZeroEntry.success).toBe(false)
    })
})
