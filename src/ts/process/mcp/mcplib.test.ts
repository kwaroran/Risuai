import { describe, expect, it, vi } from 'vitest'

vi.mock('../../globalApi.svelte', () => ({
    fetchNative: vi.fn(),
    openURL: vi.fn(),
}))
vi.mock('../../alert', () => ({
    alertInput: vi.fn(),
}))

import { MCPClient, type SseEventDetail } from './mcplib'

function streamOf(chunks: string[]) {
    const encoder = new TextEncoder()
    return new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(encoder.encode(chunk))
            }
            controller.close()
        },
    })
}

async function collectEvents(client: MCPClient, chunks: string[]) {
    const events: SseEventDetail['data'][] = []
    const listener = (event: Event) => {
        const detail = (event as CustomEvent<SseEventDetail>).detail
        if (detail.mcpClientObjectId === client.mcpClientObjectId) {
            events.push(detail.data)
        }
    }
    document.addEventListener('mcp-sse', listener)
    try {
        await client.connectSSE(streamOf(chunks))
    } finally {
        document.removeEventListener('mcp-sse', listener)
    }
    return events
}

describe('MCPClient.connectSSE', () => {
    // sse-starlette (used by the Python MCP SDK's SSE transport) terminates lines with CRLF
    it('parses events terminated by CRLF', async () => {
        const client = new MCPClient('http://localhost:8000/sse')
        const events = await collectEvents(client, [
            'event: endpoint\r\ndata: /messages/?session_id=abc\r\n\r\n',
            'event: message\r\ndata: {"jsonrpc":"2.0","id":"1","result":{"ok":true}}\r\n\r\n',
        ])
        expect(events).toHaveLength(2)
        expect(events[0].result.endpoint).toBe('/messages/?session_id=abc')
        expect(events[1].id).toBe('1')
    })

    it('parses a CRLF event split across chunks', async () => {
        const client = new MCPClient('http://localhost:8000/sse')
        const events = await collectEvents(client, [
            'event: message\r\ndata: {"jsonrpc":"2.0","id":"2","result":{}}\r',
            '\n\r',
            '\n',
        ])
        expect(events).toHaveLength(1)
        expect(events[0].id).toBe('2')
    })

    it('accepts field lines without the optional space after the colon', async () => {
        const client = new MCPClient('http://localhost:8000/sse')
        const events = await collectEvents(client, [
            'event:message\ndata:{"jsonrpc":"2.0","id":"3","result":{}}\n\n',
        ])
        expect(events).toHaveLength(1)
        expect(events[0].id).toBe('3')
    })

    it('still parses LF-terminated events', async () => {
        const client = new MCPClient('http://localhost:8000/sse')
        const events = await collectEvents(client, [
            'event: message\ndata: {"jsonrpc":"2.0","id":"4","result":{}}\n\n',
        ])
        expect(events).toHaveLength(1)
    })
})
