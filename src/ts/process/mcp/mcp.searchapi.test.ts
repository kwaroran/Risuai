import { beforeEach, describe, expect, test, vi } from 'vitest'

// Goes through the host's own registry: initializeMCPs reads the module list, builds the
// internal:searchapi client, and callMCPTool finds the tool by name and returns its text.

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
vi.mock('src/ts/storage/database.svelte', () => ({ getDatabase: () => ({}) }))
vi.mock('src/ts/stores.svelte', () => ({ DBState: {} }))
vi.mock('src/ts/alert', () => ({ alertInput: vi.fn(), alertError: vi.fn(), alertNormal: vi.fn() }))
vi.mock('src/ts/platform', () => ({ isTauri: false }))
vi.mock('src/ts/util', () => ({ sleep: async () => {} }))
vi.mock('src/ts/globalApi.svelte', () => ({ fetchNative: vi.fn() }))
vi.mock('../modules', () => ({ getModuleMcps: () => ['internal:searchapi'] }))
vi.mock('./pluginmcp', () => ({ registeredCustomPluginMCPs: new Map() }))
vi.mock('./risuaccess', async () => {
    const { MCPClientLike } = await import('./internalmcp')
    return { RisuAccessClient: class extends MCPClientLike { constructor() { super('internal:risuai') } } }
})

import { fetchNative } from 'src/ts/globalApi.svelte'
import { alertInput } from 'src/ts/alert'
import { callMCPTool, getMCPTools, initializeMCPs } from './mcp'

const BASE64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

function response(body: unknown, status = 200) {
    return { ok: status < 300, status, statusText: 'OK', text: async () => JSON.stringify(body) } as unknown as Response
}

beforeEach(() => {
    store.clear()
    store.set('searchapi-creds', { apiKey: 'registry-test-key' })
    vi.mocked(fetchNative).mockReset()
    vi.mocked(alertInput).mockReset()
})

describe('internal:searchapi through the MCP registry', () => {
    test('the tools are listed and a call answers with the results text', async () => {
        vi.mocked(fetchNative).mockImplementation(async (url: string) => {
            const q = new URL(url).searchParams.get('q')
            return response({ organic_results: [{ position: 1, title: `Result for ${q}`, link: 'https://example.com/', domain: 'example.com', snippet: 's', favicon: BASE64 }] })
        })
        await initializeMCPs()
        const tools = await getMCPTools()
        const names = tools.map(t => t.name)
        expect(names).toContain('searchapi_google_search')
        expect(names).toContain('searchapi_google_search_images')
        expect(tools.find(t => t.name === 'searchapi_google_search')?.mcpURL).toBe('internal:searchapi')
        expect(alertInput).not.toHaveBeenCalled()

        const [a, b] = await Promise.all([
            callMCPTool('searchapi_google_search', { query: 'alpha' }),
            callMCPTool('searchapi_google_search', { query: 'beta' }),
        ])
        const textA = (a[0] as any).text as string
        const textB = (b[0] as any).text as string
        expect(JSON.parse(textA).results[0].title).toBe('Result for alpha')
        expect(JSON.parse(textB).results[0].title).toBe('Result for beta')
        expect(textA).not.toContain('data:image')
        expect(vi.mocked(fetchNative).mock.calls[0][1].headers.Authorization).toBe('Bearer registry-test-key')
    })

    test('a failure reaches the model as an error through the same path', async () => {
        vi.mocked(fetchNative).mockResolvedValueOnce(response({ error: 'Invalid API key.' }, 401))
        await initializeMCPs()
        const out = await callMCPTool('searchapi_google_search', { query: 'x' })
        expect((out[0] as any).text).toMatch(/^Error: SearchApi rejected the saved API key \(HTTP 401\)/)
    })
})
