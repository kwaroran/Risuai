import { expect, test, vi } from 'vitest'

const { alertInput, alertError } = vi.hoisted(() => ({
  alertInput: vi.fn(),
  alertError: vi.fn(),
}))

vi.mock(import('src/ts/alert'), () => ({
  alertInput,
  alertError,
  alertNormal: vi.fn(),
}) as any)
vi.mock(import('src/ts/storage/database.svelte'), () => ({ getDatabase: vi.fn() }) as any)
vi.mock(import('src/ts/stores.svelte'), () => ({ DBState: { db: {} } }) as any)
vi.mock(import('src/ts/process/modules'), () => ({ getModuleMcps: vi.fn(() => []) }) as any)
vi.mock(import('src/ts/platform'), () => ({ isTauri: false }) as any)
vi.mock(import('src/ts/util'), () => ({ sleep: vi.fn() }) as any)
vi.mock(import('src/ts/globalApi.svelte'), () => ({ fetchNative: vi.fn(), openURL: vi.fn() }) as any)
vi.mock(import('../pluginmcp'), () => ({ registeredCustomPluginMCPs: {} }) as any)

import { importMCPModule } from '../mcp'

test('the import dialog offers the AI/ML API MCP preset', async () => {
  alertInput.mockResolvedValue('not-a-url')

  await importMCPModule()

  const presets: [string, string][] = alertInput.mock.calls[0][1]
  expect(presets).toContainEqual([
    'https://mcp.aimlapi.com/mcp',
    'AI/ML API MCP (https://mcp.aimlapi.com/mcp)',
  ])
  expect(alertError).toHaveBeenCalledWith('Invalid URL')
})
