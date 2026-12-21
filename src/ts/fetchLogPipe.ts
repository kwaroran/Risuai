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
    if (!entry || !readableStream || typeof readableStream.tee !== 'function') {
        return readableStream
    }

    const [logStream, passThroughStream] = readableStream.tee();

    (async () => {
        const reader = logStream.getReader()
        const decoder = new TextDecoder()
        let text = ''
        let totalBytes = 0
        let truncated = false
        try {
            while (true) {
                const { done, value } = await reader.read()
                if (done) {
                    break
                }
                if (!value || value.byteLength === 0) {
                    continue
                }
                if (totalBytes + value.byteLength > maxBytes) {
                    const remaining = Math.max(0, maxBytes - totalBytes)
                    if (remaining > 0) {
                        text += decoder.decode(value.subarray(0, remaining), { stream: true })
                    }
                    truncated = true
                    try {
                        await reader.cancel()
                    } catch {
                        // ignore cancel errors on log branch
                    }
                    break
                }
                totalBytes += value.byteLength
                text += decoder.decode(value, { stream: true })
            }
            text += decoder.decode()
            entry.response = truncated ? `${text}\n\n...[truncated after ${maxBytes} bytes]` : text
        } catch {
            text += decoder.decode()
            if (text) {
                entry.response = text
            }
        } finally {
            try {
                reader.releaseLock()
            } catch {
                // already released
            }
        }
    })()

    return passThroughStream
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
