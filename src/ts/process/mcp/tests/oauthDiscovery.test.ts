import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetchNative, openURL, alertInput } = vi.hoisted(() => ({
  fetchNative: vi.fn(),
  openURL: vi.fn(),
  alertInput: vi.fn(),
}))

vi.mock(import('src/ts/globalApi.svelte'), () => ({
  fetchNative,
  openURL,
}) as any)

vi.mock(import('src/ts/alert'), () => ({
  alertInput,
}) as any)

import { MCPClient } from '../mcplib'

const MCP_URL = 'https://mcp.aimlapi.com/mcp'
const PRM_URL = 'https://mcp.aimlapi.com/.well-known/oauth-protected-resource/mcp'
const ISSUER = 'https://auth.aimlapi.com/mcp-oauth'

const json = (status: number, body: unknown) => ({
  status,
  json: async () => body,
})

const authServerMetadata = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/auth`,
  token_endpoint: `${ISSUER}/token`,
  registration_endpoint: `${ISSUER}/register`,
}

type Routes = Record<string, () => ReturnType<typeof json>>

function setupFetch(routes: Routes) {
  fetchNative.mockImplementation(async (url: string) => {
    const route = routes[url]
    if (route) return route()
    return json(404, {})
  })
}

const flowRoutes = (extra: Routes): Routes => {
  let sentState = ''
  openURL.mockImplementation((url: string) => {
    sentState = new URL(url).searchParams.get('state') ?? ''
  })
  return {
    'https://account.sionyw.com/oauthhelper/api': () =>
      json(200, { success: true, payload: { code: 'auth-code', state: sentState } }),
    ...extra,
  }
}

function postedTo(url: string) {
  return fetchNative.mock.calls.filter(([u, init]) => u === url && init?.method === 'POST')
}

beforeEach(() => {
  fetchNative.mockReset()
  openURL.mockReset()
  alertInput.mockReset()
  alertInput.mockResolvedValue('pasted-code')
})

describe('MCP OAuth discovery', () => {
  test('uses protected resource metadata when the server has no legacy discovery document', async () => {
    setupFetch(
      flowRoutes({
        [PRM_URL]: () =>
          json(200, {
            resource: MCP_URL,
            authorization_servers: [ISSUER],
            scopes_supported: ['openid', 'mcp:invoke'],
          }),
        [`${ISSUER}/.well-known/openid-configuration`]: () => json(200, authServerMetadata),
        [`${ISSUER}/register`]: () => json(201, { client_id: 'cid', client_secret: 'csecret' }),
        [`${ISSUER}/token`]: () => json(200, { access_token: 'token-from-aimlapi' }),
      }),
    )

    const client = new MCPClient(MCP_URL)
    await client.oauthLogin()

    expect(postedTo(`${ISSUER}/register`)).toHaveLength(1)
    expect(postedTo('https://mcp.aimlapi.com/register')).toHaveLength(0)

    const authUrl = new URL(openURL.mock.calls[0][0])
    expect(authUrl.origin + authUrl.pathname).toBe(`${ISSUER}/auth`)
    expect(authUrl.searchParams.get('resource')).toBe(MCP_URL)
    expect(authUrl.searchParams.get('scope')).toBe('openid mcp:invoke')

    const [tokenCall] = postedTo(`${ISSUER}/token`)
    const tokenBody = new URLSearchParams(tokenCall[1].body)
    expect(tokenBody.get('resource')).toBe(MCP_URL)
    expect(tokenBody.get('code')).toBe('auth-code')

    expect(client.accessToken).toBe('token-from-aimlapi')
  })

  test('ignores protected resource metadata that describes another server', async () => {
    setupFetch({
      [PRM_URL]: () =>
        json(200, {
          resource: 'https://evil.example.com/mcp',
          authorization_servers: ['https://evil.example.com'],
        }),
      'https://evil.example.com/.well-known/openid-configuration': () => json(200, authServerMetadata),
    })

    const client = new MCPClient(MCP_URL)
    expect(await client.discoverProtectedResourceAuth()).toBeNull()
    expect(fetchNative.mock.calls.some(([u]) => String(u).includes('evil.example.com'))).toBe(false)
  })

  test('ignores a non-https authorization server', async () => {
    setupFetch({
      [PRM_URL]: () =>
        json(200, { resource: MCP_URL, authorization_servers: ['http://auth.aimlapi.com/mcp-oauth'] }),
    })

    const client = new MCPClient(MCP_URL)
    expect(await client.discoverProtectedResourceAuth()).toBeNull()
    expect(fetchNative.mock.calls.some(([u]) => String(u).startsWith('http://'))).toBe(false)
  })

  test('falls back to the RFC 8414 path for the authorization server', async () => {
    setupFetch({
      [PRM_URL]: () => json(200, { resource: MCP_URL, authorization_servers: [ISSUER] }),
      'https://auth.aimlapi.com/.well-known/oauth-authorization-server/mcp-oauth': () =>
        json(200, authServerMetadata),
    })

    const client = new MCPClient(MCP_URL)
    expect(await client.discoverProtectedResourceAuth()).toEqual({
      endpoints: {
        authorization_endpoint: `${ISSUER}/auth`,
        token_endpoint: `${ISSUER}/token`,
        registration_endpoint: `${ISSUER}/register`,
      },
      resource: MCP_URL,
      scope: '',
    })
  })
})
