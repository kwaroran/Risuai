// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    fetchNative: vi.fn(),
    openURL: vi.fn(),
    alertInput: vi.fn(),
}))

vi.mock('../../globalApi.svelte', () => ({
    fetchNative: mocks.fetchNative,
    openURL: mocks.openURL,
}))
vi.mock('../../alert', () => ({ alertInput: mocks.alertInput }))

import { MCPClient } from './mcplib'

const HELPER_API = 'https://account.sionyw.com/oauthhelper/api'

function json(body: unknown, status = 200){
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** Mocks the OAuth server; the helper answers with whatever payloadState returns for the sent state. */
function mockServer(payloadState: (sentState: string) => string){
    let sentState = ''
    mocks.openURL.mockImplementation((url: string) => {
        sentState = new URL(url).searchParams.get('state') ?? ''
    })
    mocks.fetchNative.mockImplementation(async (url: string, init: any) => {
        if(url.endsWith('/.well-known/oauth-authorization-server')){
            return json({
                authorization_endpoint: 'https://mcp.test/authorize',
                token_endpoint: 'https://mcp.test/token',
                registration_endpoint: 'https://mcp.test/register',
            })
        }
        if(url === 'https://mcp.test/register'){
            return json({ client_id: 'cid', client_secret: 'csecret' }, 201)
        }
        if(url === HELPER_API){
            return json({ success: true, payload: { code: 'auth-code', state: payloadState(sentState) } })
        }
        if(url === 'https://mcp.test/token'){
            return json({ access_token: 'mcp-access', refresh_token: 'mcp-refresh' })
        }
        throw new Error('unexpected request ' + url)
    })
}

beforeEach(() => {
    mocks.fetchNative.mockReset()
    mocks.openURL.mockReset()
    mocks.alertInput.mockReset()
    mocks.alertInput.mockResolvedValue('pasted-code')
})

describe('MCPClient.oauthLogin state check', () => {
    it('throws when the helper payload has a different state', async () => {
        mockServer(() => 'other-state')
        const client = new MCPClient('https://mcp.test/mcp')

        await expect(client.oauthLogin()).rejects.toThrow(/state/i)

        const urls = mocks.fetchNative.mock.calls.map(([url]) => url)
        expect(urls).not.toContain('https://mcp.test/token')
        expect(client.accessToken).toBeNull()
    })

    it('throws when the helper payload has no state', async () => {
        mockServer(() => undefined)
        const client = new MCPClient('https://mcp.test/mcp')

        await expect(client.oauthLogin()).rejects.toThrow(/state/i)
    })

    it('continues to the token exchange when the state matches', async () => {
        mockServer((sent) => sent)
        const client = new MCPClient('https://mcp.test/mcp')

        await client.oauthLogin()

        expect(client.accessToken).toBe('mcp-access')
        const helperCall = mocks.fetchNative.mock.calls.find(([url]) => url === HELPER_API)
        // no Content-Type: keeps the request free of a CORS preflight
        expect(Object.keys(helperCall[1].headers).map((k) => k.toLowerCase())).not.toContain('content-type')
    })
})
