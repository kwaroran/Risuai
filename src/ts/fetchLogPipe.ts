export interface FetchLogEntryLike {
    response: string
    success: boolean
    status?: number
}

export const MAX_PIPE_FETCH_LOG_BYTES = 2 * 1024 * 1024

export function isBinaryContentType(contentType: string | null): boolean {
    if (!contentType) {
        return false
    }
    const ct = contentType.toLowerCase().split(';')[0].trim()
    return ct.startsWith('image/')
        || ct.startsWith('audio/')
        || ct.startsWith('video/')
        || ct.startsWith('font/')
        || ct === 'application/octet-stream'
        || ct === 'application/pdf'
        || ct === 'application/zip'
}

export function pipeFetchLogEntry(
    entry: FetchLogEntryLike | null | undefined,
    readableStream: ReadableStream<Uint8Array>,
    maxBytes = MAX_PIPE_FETCH_LOG_BYTES
): ReadableStream<Uint8Array> {
    if (!entry || !readableStream || typeof readableStream.getReader !== 'function' || readableStream.locked) {
        return readableStream
    }

    const reader = readableStream.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let totalBytes = 0
    let truncated = false
    let finalized = false

    const finalize = (writeWhenEmpty: boolean) => {
        if (finalized) {
            return
        }
        finalized = true
        text += decoder.decode()
        if (truncated) {
            entry.response = `${text}\n\n...[truncated after ${maxBytes} bytes]`
        } else if (text || writeWhenEmpty) {
            entry.response = text
        }
    }

    const release = () => {
        try {
            reader.releaseLock()
        } catch {
            // already released
        }
    }

    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const { done, value } = await reader.read()
                if (done) {
                    finalize(true)
                    release()
                    controller.close()
                    return
                }
                if (value && value.byteLength > 0 && !truncated) {
                    if (totalBytes + value.byteLength > maxBytes) {
                        const remaining = Math.max(0, maxBytes - totalBytes)
                        if (remaining > 0) {
                            text += decoder.decode(value.subarray(0, remaining), { stream: true })
                        }
                        totalBytes = maxBytes
                        truncated = true
                    } else {
                        totalBytes += value.byteLength
                        text += decoder.decode(value, { stream: true })
                    }
                }
                controller.enqueue(value)
            } catch (err) {
                finalize(false)
                release()
                controller.error(err)
            }
        },
        async cancel(reason) {
            finalize(false)
            try {
                await reader.cancel(reason)
            } catch {
                // ignore cancel errors on underlying stream
            } finally {
                release()
            }
        },
    }, { highWaterMark: 0 })
}

export function attachFetchLogToResponse(
    entry: FetchLogEntryLike | null | undefined,
    res: Response,
    maxBytes = MAX_PIPE_FETCH_LOG_BYTES
): Response {
    if (!entry || !res || typeof res !== 'object') {
        return res
    }
    if (typeof res.status === 'number') {
        entry.status = res.status
        entry.success = Boolean(res.ok)
    }
    if (res.status === 204 || res.status === 205 || res.status === 304 || !res.body) {
        entry.response = ''
        return res
    }
    if (typeof res.status === 'number' && (res.status < 200 || res.status > 599)) {
        return res
    }
    if (res.body.locked) {
        return res
    }
    const contentType = typeof res.headers?.get === 'function' ? res.headers.get('content-type') : null
    if (isBinaryContentType(contentType)) {
        entry.response = '[Binary Response]'
        return res
    }
    const pipedBody = pipeFetchLogEntry(entry, res.body, maxBytes)
    if (pipedBody === res.body) {
        return res
    }
    return new Response(pipedBody, {
        headers: res.headers,
        status: res.status,
        statusText: res.statusText,
    })
}
