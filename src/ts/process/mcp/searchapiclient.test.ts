import { beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, unknown>()

vi.mock('localforage', () => ({
    default: {
        createInstance: () => ({
            getItem: async (key: string) => store.get(key) ?? null,
            setItem: async (key: string, value: unknown) => { store.set(key, value) },
            removeItem: async (key: string) => { store.delete(key) },
        }),
    },
}))
vi.mock('../../alert', () => ({ alertInput: vi.fn() }))
vi.mock('../../globalApi.svelte', () => ({ fetchNative: vi.fn() }))
vi.mock('./internalmcp', () => ({
    MCPClientLike: class {
        serverInfo = { serverInfo: { name: '', version: '' }, instructions: '' }
        constructor(public url: string) {}
    },
}))

import { alertInput } from '../../alert'
import { fetchNative } from '../../globalApi.svelte'
import {
    SEARCHAPI_TIMEOUT_MS,
    SEARCHAPI_URL,
    SearchApiClient,
    parseSearchApiWebResults,
    resolveResultSite,
    resolveSearchApiCount,
    resolveSearchApiCountry,
    resolveSearchApiLanguage,
} from './searchapiclient'

const KEY = 'test-searchapi-key-0123456789'
const BASE64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

// Shaped like a real engine=google answer: organic rows with base64 favicons and thumbnails,
// a side block with more images, a Google redirect link and a row without a title.
const webBody = () => ({
    search_metadata: { id: 'search_abc', status: 'Success', engine: 'google' },
    search_information: { query_displayed: 'risu ai', total_results: 1234 },
    top_stories: [{ title: 'Story', link: 'https://news.example.com/s', thumbnail: BASE64, source: 'News' }],
    organic_results: [
        { position: 1, title: 'RisuAI', link: 'https://risuai.net/', domain: 'risuai.net', snippet: 'A chat frontend.', favicon: BASE64, thumbnail: BASE64, date: 'Dec 1, 2026' },
        { position: 2, title: 'Redirected', link: 'https://www.google.com/goto?url=abc', domain: 'docs.risuai.net', snippet: 'Via a Google redirect.', favicon: BASE64 },
        { position: 3, link: 'https://github.com/kwaroran/Risuai', domain: 'github.com', snippet: 'No title here.', favicon: BASE64 },
        { position: 4, title: 'Other', link: 'https://example.org/x', domain: 'example.org', snippet: 'Fourth.', thumbnail: BASE64 },
    ],
})

const imagesBody = () => ({
    search_metadata: { id: 'search_img', status: 'Success', engine: 'google_images' },
    images: [
        { position: 1, title: 'Logo', source: { name: 'risuai.net', link: 'https://risuai.net/about' }, original: { link: 'https://risuai.net/logo.png', width: 512, height: 512 }, thumbnail: BASE64 },
        { position: 2, title: 'Inline only', source: { name: 'x' }, original: { link: BASE64, width: 1, height: 1 }, thumbnail: BASE64 },
        { position: 3, title: 'Banner', source: { name: 'github.com', link: 'https://github.com/kwaroran/Risuai' }, original: { link: 'https://example.org/banner.jpg', width: 1200, height: 300 }, thumbnail: BASE64 },
    ],
})

function response(body: unknown, status = 200, statusText = 'OK') {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    return { ok: status >= 200 && status < 300, status, statusText, text: async () => text } as unknown as Response
}

function client(): SearchApiClient {
    return new SearchApiClient()
}

function lastRequest() {
    const calls = vi.mocked(fetchNative).mock.calls
    const [url, init] = calls[calls.length - 1]
    return { url: new URL(url as string), init: init as any }
}

async function search(args: Record<string, unknown>, body: unknown = webBody()) {
    vi.mocked(fetchNative).mockResolvedValueOnce(response(body))
    const c = client()
    await c.checkHandshake()
    const out = await c.callTool('searchapi_google_search', args)
    return { text: out[0].type === 'text' ? out[0].text : '', out }
}

beforeEach(() => {
    store.clear()
    store.set('searchapi-creds', { apiKey: KEY })
    vi.mocked(fetchNative).mockReset()
    vi.mocked(alertInput).mockReset()
})

describe('resolveSearchApiLanguage', () => {
    test('passes listed codes and maps the usual variants', () => {
        expect(resolveSearchApiLanguage('en')).toBe('en')
        expect(resolveSearchApiLanguage('pt-BR')).toBe('pt-br')
        expect(resolveSearchApiLanguage('en-GB')).toBe('en')
        expect(resolveSearchApiLanguage('he')).toBe('iw')
        expect(resolveSearchApiLanguage('zh_TW')).toBe('zh-tw')
        expect(resolveSearchApiLanguage('zh')).toBe('zh-cn')
        expect(resolveSearchApiLanguage(' ')).toBeUndefined()
        expect(resolveSearchApiLanguage(undefined)).toBeUndefined()
    })

    test('refuses a code Google does not know instead of dropping it', () => {
        expect(() => resolveSearchApiLanguage('klingon')).toThrow(/Language "klingon"/)
    })
})

describe('resolveSearchApiCountry and resolveSearchApiCount', () => {
    test('country is a two-letter code', () => {
        expect(resolveSearchApiCountry('BR')).toBe('br')
        expect(resolveSearchApiCountry('')).toBeUndefined()
        expect(() => resolveSearchApiCountry('Brazil')).toThrow(/Country "Brazil"/)
    })

    test('count stays between 1 and 10', () => {
        expect(resolveSearchApiCount(undefined)).toBe(10)
        expect(resolveSearchApiCount(3.7)).toBe(3)
        expect(resolveSearchApiCount(0)).toBe(1)
        expect(resolveSearchApiCount(50)).toBe(10)
    })
})

describe('resolveResultSite', () => {
    test('uses the domain field first and never names google.com for a redirect', () => {
        expect(resolveResultSite({ link: 'https://www.google.com/goto?url=x', domain: 'Docs.Example.com' })).toBe('docs.example.com')
        expect(resolveResultSite({ link: 'https://www.google.com/goto?url=x' })).toBeUndefined()
        expect(resolveResultSite({ link: 'https://Example.org/page' })).toBe('example.org')
    })
})

describe('parseSearchApiWebResults', () => {
    test('a redirect without domain is dropped only while a site filter is active', () => {
        const data = { organic_results: [{ title: 'R', link: 'https://www.google.com/goto?url=x', snippet: 's' }] }
        expect(parseSearchApiWebResults(data, 10)).toHaveLength(1)
        expect(parseSearchApiWebResults(data, 10, 'example.com')).toHaveLength(0)
    })

    test('a site filter keeps the site and its subdomains and drops other hosts', () => {
        const data = { organic_results: [
            { title: 'A', link: 'https://www.example.com/a', domain: 'www.example.com' },
            { title: 'B', link: 'https://docs.example.com/b', domain: 'docs.example.com' },
            { title: 'C', link: 'https://notexample.com/c', domain: 'notexample.com' },
            { title: 'D', link: 'https://www.google.com/goto?url=d', domain: 'blog.example.com' },
        ] }
        expect(parseSearchApiWebResults(data, 10, 'example.com').map(r => r.title)).toEqual(['A', 'B', 'D'])
    })

    test('rows without a link are skipped and odd fields do not break the rest', () => {
        const data = { organic_results: [null, { title: 'no link' }, { link: 'https://a.example/', title: 7, snippet: null, date: 3 }] }
        expect(parseSearchApiWebResults(data, 10)).toEqual([{ position: 1, title: 'https://a.example/', link: 'https://a.example/', snippet: '', site: 'a.example' }])
    })
})

describe('SearchApiClient request', () => {
    test('sends engine=google, the query, page and safe with a Bearer header and a timeout', async () => {
        await search({ query: 'risu ai' })
        const { url, init } = lastRequest()
        expect(`${url.origin}${url.pathname}`).toBe(SEARCHAPI_URL)
        expect(url.searchParams.get('engine')).toBe('google')
        expect(url.searchParams.get('q')).toBe('risu ai')
        expect(url.searchParams.get('page')).toBe('1')
        expect(url.searchParams.get('safe')).toBe('active')
        expect(url.searchParams.has('num')).toBe(false)
        expect(url.searchParams.has('api_key')).toBe(false)
        expect(init.method).toBe('GET')
        expect(init.headers.Authorization).toBe(`Bearer ${KEY}`)
        expect(init.requestTimeoutMs).toBe(SEARCHAPI_TIMEOUT_MS)
    })

    test('every setting the tool offers reaches the request', async () => {
        await search({ query: 'risu', page: 3, timePeriod: 'last_week', site: 'reddit.com', fileType: '.pdf', language: 'pt-BR', country: 'BR', safe: 'off' })
        const { url } = lastRequest()
        expect(url.searchParams.get('q')).toBe('risu site:reddit.com filetype:pdf')
        expect(url.searchParams.get('page')).toBe('3')
        expect(url.searchParams.get('time_period')).toBe('last_week')
        expect(url.searchParams.get('hl')).toBe('pt-br')
        expect(url.searchParams.get('gl')).toBe('br')
        expect(url.searchParams.get('safe')).toBe('off')
        expect(url.searchParams.has('tbs')).toBe(false)
    })

    test('a language Google does not know is refused, not dropped', async () => {
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search', { query: 'x', language: 'klingon' })
        expect(out[0]).toMatchObject({ type: 'text' })
        expect((out[0] as any).text).toMatch(/^Error: Language "klingon"/)
        expect(fetchNative).not.toHaveBeenCalled()
    })

    test('an empty query does not call the API', async () => {
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search', { query: '  ' })
        expect((out[0] as any).text).toBe('Search query cannot be empty.')
        expect(fetchNative).not.toHaveBeenCalled()
    })
})

describe('SearchApiClient results', () => {
    test('maps title, link, snippet, site and date; the link is the title when there is none', async () => {
        const { text } = await search({ query: 'risu ai' })
        const parsed = JSON.parse(text)
        expect(parsed.resultsCount).toBe(4)
        expect(parsed.requested).toBe(10)
        expect(parsed.note).toMatch(/4 results on this page, fewer than the 10 requested/)
        expect(parsed.results[0]).toEqual({ position: 1, title: 'RisuAI', link: 'https://risuai.net/', snippet: 'A chat frontend.', site: 'risuai.net', date: 'Dec 1, 2026' })
        expect(parsed.results[1].site).toBe('docs.risuai.net')
        expect(parsed.results[1].link).toBe('https://www.google.com/goto?url=abc')
        expect(parsed.results[2].title).toBe('https://github.com/kwaroran/Risuai')
    })

    test('num trims the page on our side', async () => {
        const { text } = await search({ query: 'risu ai', num: 2 })
        const parsed = JSON.parse(text)
        expect(parsed.resultsCount).toBe(2)
        expect(parsed.results.map((r: any) => r.position)).toEqual([1, 2])
        expect(parsed.note).toBeUndefined()
    })

    test('no base64 image reaches the text the model reads', async () => {
        const { text } = await search({ query: 'risu ai' })
        expect(text).not.toContain('data:image')
        expect(text).not.toContain('favicon')
        expect(text).not.toContain('thumbnail')
        expect(text).not.toContain('top_stories')
    })

    test('two searches at the same time both get their own answer', async () => {
        const a = webBody()
        a.organic_results = [a.organic_results[0]]
        const b = webBody()
        b.organic_results = [b.organic_results[3]]
        vi.mocked(fetchNative).mockImplementation(async (url: string) => {
            const q = new URL(url).searchParams.get('q')
            await new Promise(r => setTimeout(r, q === 'first' ? 20 : 1))
            return response(q === 'first' ? a : b)
        })
        const c = client()
        await c.checkHandshake()
        const [first, second] = await Promise.all([
            c.callTool('searchapi_google_search', { query: 'first' }),
            c.callTool('searchapi_google_search', { query: 'second' }),
        ])
        expect(JSON.parse((first[0] as any).text).results[0].title).toBe('RisuAI')
        expect(JSON.parse((second[0] as any).text).results[0].title).toBe('Other')
    })
})

describe('SearchApiClient failures', () => {
    test('a search that found nothing is "no results", in both shapes SearchApi uses', async () => {
        const empty1 = { search_metadata: { status: 'Success' }, error: "Google didn't return any results." }
        expect((await search({ query: 'zzqqxx' }, empty1)).text).toBe('No search results found for query: "zzqqxx"')
        const empty2 = { search_metadata: { status: 'Success' }, search_information: { query_displayed: 'zzqqxx' } }
        expect((await search({ query: 'zzqqxx' }, empty2)).text).toBe('No search results found for query: "zzqqxx"')
    })

    test('any other error on a 200 is a failure, not an empty result', async () => {
        const { text } = await search({ query: 'x' }, { search_metadata: { status: 'Error' }, error: 'Engine is temporarily unavailable.' })
        expect(text).toBe('Error: SearchApi error: Engine is temporarily unavailable.')
    })

    test('401 names the key, forgets it and asks again on the next call, never printing the key', async () => {
        vi.mocked(fetchNative).mockResolvedValueOnce(response({ error: 'Invalid API key.' }, 401, 'Unauthorized'))
        const c = client()
        await c.checkHandshake()
        const first = await c.callTool('searchapi_google_search', { query: 'x' })
        expect((first[0] as any).text).toMatch(/^Error: SearchApi rejected the saved API key \(HTTP 401\)/)
        expect((first[0] as any).text).not.toContain(KEY)
        expect(store.has('searchapi-creds')).toBe(false)

        vi.mocked(alertInput).mockResolvedValueOnce('new-key-after-401')
        vi.mocked(fetchNative).mockResolvedValueOnce(response(webBody()))
        const second = await c.callTool('searchapi_google_search', { query: 'x' })
        expect(alertInput).toHaveBeenCalledTimes(1)
        expect(lastRequest().init.headers.Authorization).toBe('Bearer new-key-after-401')
        expect(JSON.parse((second[0] as any).text).resultsCount).toBe(4)
        expect(store.get('searchapi-creds')).toEqual({ apiKey: 'new-key-after-401' })
    })

    test('429 is reported as a limit, not as no results', async () => {
        vi.mocked(fetchNative).mockResolvedValueOnce(response({ error: 'Too many requests.' }, 429, 'Too Many Requests'))
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search', { query: 'x' })
        expect((out[0] as any).text).toMatch(/^Error: SearchApi refused the request \(HTTP 429\)/)
        expect(store.has('searchapi-creds')).toBe(true)
    })

    test('other HTTP errors carry the status and the API message only', async () => {
        vi.mocked(fetchNative).mockResolvedValueOnce(response('<html>Bad Gateway</html>', 502, 'Bad Gateway'))
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search', { query: 'x' })
        expect((out[0] as any).text).toBe('Error: SearchApi error (HTTP 502): Bad Gateway')
    })

    test('a timeout is an error that says how long it waited', async () => {
        const abort = new Error('The operation was aborted')
        abort.name = 'AbortError'
        vi.mocked(fetchNative).mockRejectedValueOnce(abort)
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search', { query: 'x' })
        expect((out[0] as any).text).toBe('Error: SearchApi did not answer within 30 seconds.')
    })

    test('a network failure is an error, not an empty result', async () => {
        vi.mocked(fetchNative).mockRejectedValueOnce(new Error('Failed to fetch'))
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search', { query: 'x' })
        expect((out[0] as any).text).toBe('Error: SearchApi request failed before an answer arrived: Failed to fetch')
    })
})

describe('SearchApiClient credentials', () => {
    test('a saved key is used without asking', async () => {
        await search({ query: 'x' })
        expect(alertInput).not.toHaveBeenCalled()
    })

    test('first setup asks once and stores the trimmed key', async () => {
        store.clear()
        vi.mocked(alertInput).mockResolvedValueOnce(`  ${KEY}  `)
        vi.mocked(fetchNative).mockResolvedValueOnce(response(webBody()))
        const c = client()
        await c.checkHandshake()
        await c.checkHandshake()
        expect(alertInput).toHaveBeenCalledTimes(1)
        expect(store.get('searchapi-creds')).toEqual({ apiKey: KEY })
        await c.callTool('searchapi_google_search', { query: 'x' })
        expect(lastRequest().init.headers.Authorization).toBe(`Bearer ${KEY}`)
    })

    test('an empty answer at setup is an error', async () => {
        store.clear()
        vi.mocked(alertInput).mockResolvedValueOnce('')
        await expect(client().checkHandshake()).rejects.toThrow('SearchApi API key is required')
    })
})

describe('SearchApiClient images', () => {
    test('sends engine=google_images with the filters and returns image rows without thumbnails', async () => {
        vi.mocked(fetchNative).mockResolvedValueOnce(response(imagesBody()))
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search_images', { query: 'risu logo', imageSize: 'large', imageType: 'photo', imageColor: 'transparent', page: 2 })
        const { url } = lastRequest()
        expect(url.searchParams.get('engine')).toBe('google_images')
        expect(url.searchParams.get('q')).toBe('risu logo')
        expect(url.searchParams.get('size')).toBe('large')
        expect(url.searchParams.get('image_type')).toBe('photo')
        expect(url.searchParams.get('color')).toBe('transparent')
        expect(url.searchParams.get('page')).toBe('2')
        const text = (out[0] as any).text as string
        const parsed = JSON.parse(text)
        expect(parsed.resultsCount).toBe(2)
        expect(parsed.results[0]).toEqual({ position: 1, title: 'Logo', link: 'https://risuai.net/logo.png', width: 512, height: 512, source: 'risuai.net', sourceLink: 'https://risuai.net/about' })
        expect(parsed.results[1].title).toBe('Banner')
        expect(text).not.toContain('data:image')
        expect(text).not.toContain('thumbnail')
    })

    test('no images is "no results"', async () => {
        vi.mocked(fetchNative).mockResolvedValueOnce(response({ search_metadata: { status: 'Success' }, error: "Google didn't return any results." }))
        const c = client()
        await c.checkHandshake()
        const out = await c.callTool('searchapi_google_search_images', { query: 'zzqqxx' })
        expect((out[0] as any).text).toBe('No image results found for query: "zzqqxx"')
    })
})

describe('SearchApiClient tools', () => {
    test('lists two tools and answers unknown names', async () => {
        const c = client()
        const tools = await c.getToolList()
        expect(tools.map(t => t.name)).toEqual(['searchapi_google_search', 'searchapi_google_search_images'])
        const out = await c.callTool('nope', {})
        expect((out[0] as any).text).toBe('Unknown tool: nope')
    })
})
