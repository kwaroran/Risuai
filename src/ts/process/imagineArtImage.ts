// ImagineArt image generation (https://api.imagine.art/v1).
// Submit returns 202 with a generation id; poll the status endpoint
// until the generation completes or fails. Output URLs are signed
// and temporary, so callers should treat them like other remote
// image URLs in this app.

export interface ImagineArtImageConfig {
    key: string
    model: string
    aspectRatio: string
}

export interface ImagineArtFetchResult {
    ok: boolean
    status?: number
    data: any
}

export type ImagineArtFetch = (
    url: string,
    options: { method?: 'POST' | 'GET'; headers?: Record<string, string>; body?: any }
) => Promise<ImagineArtFetchResult>

const API_BASE = 'https://api.imagine.art/v1'

export function buildImagineArtRequest(prompt: string, config: ImagineArtImageConfig) {
    return {
        url: `${API_BASE}/image/generate`,
        body: {
            model: config.model || 'imagineart-2.0',
            input: {
                prompt,
                aspect_ratio: config.aspectRatio || '1:1',
            },
        },
    }
}

export function imagineArtStatusUrl(id: string) {
    return `${API_BASE}/generations/${encodeURIComponent(id)}/status`
}

/**
 * Generate one image and return its URL.
 * Throws an Error with a user-readable message on submit failure,
 * a failed generation, or a poll timeout.
 */
export async function generateImagineArtImage(
    prompt: string,
    config: ImagineArtImageConfig,
    fetchFn: ImagineArtFetch,
    options: { pollIntervalMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<string> {
    const pollIntervalMs = options.pollIntervalMs ?? 3000
    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
    }

    const { url, body } = buildImagineArtRequest(prompt, config)
    const submitted = await fetchFn(url, { method: 'POST', headers, body })
    const id = submitted.data?.data?.id
    if (!submitted.ok || !id) {
        throw new Error(`ImagineArt submit failed: ${JSON.stringify(submitted.data)}`)
    }

    const deadline = Date.now() + timeoutMs
    while (true) {
        const res = await fetchFn(imagineArtStatusUrl(id), { method: 'GET', headers })
        if (!res.ok) {
            throw new Error(`ImagineArt status check failed: ${JSON.stringify(res.data)}`)
        }
        const generation = res.data?.data
        if (generation?.status === 'completed') {
            const imageUrl = generation.images?.[0]?.url
            if (!imageUrl) {
                throw new Error('ImagineArt generation completed without an image URL')
            }
            return imageUrl
        }
        if (generation?.status === 'failed') {
            throw new Error(`ImagineArt generation failed: ${JSON.stringify(generation)}`)
        }
        if (Date.now() + pollIntervalMs > deadline) {
            throw new Error('ImagineArt generation timed out')
        }
        await sleep(pollIntervalMs)
    }
}
