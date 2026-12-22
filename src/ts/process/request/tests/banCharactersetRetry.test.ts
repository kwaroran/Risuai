import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer } from 'src/ts/model/types'

// A request loop that never ends would hang the suite, so every test passes an abort
// signal that trips once the providers have been called this many times.
const MAX_CALLS = 20
const BANNED = '안녕하세요'
const ALLOWED = 'hello'

const mocks = vi.hoisted(() => ({
    db: {} as Record<string, unknown>,
    provider: vi.fn(),
    cleanProvider: vi.fn(),
}))

vi.mock('src/ts/storage/database.svelte', () => ({
    getDatabase: () => mocks.db,
    // a group chat skips the request trigger, keeping the test on the retry loop
    getCurrentCharacter: () => ({ type: 'group' }),
    getCurrentChat: () => ({}),
}))

vi.mock('src/ts/plugins/plugins.svelte', () => ({
    pluginProcess: vi.fn(),
    pluginV2: {
        providers: new Map([
            ['TestProvider', mocks.provider],
            ['CleanProvider', mocks.cleanProvider],
        ]),
        replacerbeforeRequest: new Set(),
        replacerafterRequest: new Set(),
    },
}))

// plugin models are served by the mocked providers; any other id is the Echo model,
// which is not a plugin model and so may fall back to the next model
vi.mock('src/ts/model/modellist', async () => ({
    ...(await import('src/ts/model/types')),
    getModelInfo: (id: string) => ({
        id,
        name: id,
        internalID: id,
        provider: id.startsWith('pluginmodel:::') ? LLMProvider.AsIs : LLMProvider.Echo,
        format: id.startsWith('pluginmodel:::') ? LLMFormat.Plugin : LLMFormat.Echo,
        flags: [LLMFlags.hasFullSystemPrompt],
        parameters: [],
        tokenizer: LLMTokenizer.Unknown,
    }),
}))

vi.mock('src/ts/process/request/shared', () => ({
    applyParameters: (data: unknown) => data,
    applyAdditionalParameters: vi.fn(),
    getAdditionalParameters: vi.fn(),
}))

vi.mock('src/ts/process/triggers', () => ({ runTrigger: vi.fn() }))

vi.mock('src/ts/parser/parser.svelte', () => ({
    risuChatParser: (text: string) => text,
    risuEscape: (text: string) => text,
    risuUnescape: (text: string) => text,
}))

import { requestChatData } from '../request'

let controller: AbortController
let totalCalls = 0
let echoCalls = 0
let echoReply = BANNED

function countCall() {
    totalCalls += 1
    if (totalCalls >= MAX_CALLS) {
        controller.abort()
    }
}

type PluginReply = { success: boolean, content: string, noRetry?: boolean }

const ok = (content: string): PluginReply => ({ success: true, content })
const fail = (content: string): PluginReply => ({ success: false, content })

/** replies in order, then keeps repeating the last one */
function replyWith(provider: ReturnType<typeof vi.fn>, ...replies: PluginReply[]) {
    let i = 0
    provider.mockImplementation(async () => {
        countCall()
        const reply = replies[Math.min(i, replies.length - 1)]
        i += 1
        return reply
    })
}

function request() {
    return requestChatData({
        formated: [{ role: 'user', content: 'hello' }],
        bias: {},
        tools: [],
    }, 'model', controller.signal)
}

beforeEach(() => {
    controller = new AbortController()
    totalCalls = 0
    echoCalls = 0
    echoReply = BANNED
    mocks.provider.mockReset()
    mocks.cleanProvider.mockReset()
    replyWith(mocks.cleanProvider, ok(ALLOWED))
    mocks.db = {
        aiModel: 'pluginmodel:::TestProvider',
        subModel: 'pluginmodel:::TestProvider',
        fallbackModels: {},
        requestRetrys: 2,
        maxResponse: 300,
        temperature: 80,
        useStreaming: false,
        genTime: 1,
        banCharacterset: ['Hangul'],
    }
    // requestEcho reads echoMessage once per request, so the getter counts Echo requests
    Object.defineProperty(mocks.db, 'echoMessage', {
        get() {
            echoCalls += 1
            countCall()
            return echoReply
        },
    })
})

describe('banCharacterset with filtering disabled', () => {
    it.each([
        ['an empty list', []],
        ['no setting', undefined],
    ])('returns any reply after one request with %s', async (_label, banCharacterset) => {
        mocks.db.banCharacterset = banCharacterset
        replyWith(mocks.provider, ok(BANNED))

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(1)
        expect(res).toMatchObject({ type: 'success', result: BANNED })
    })

    it('keeps ordinary retries at requestRetrys', async () => {
        mocks.db.banCharacterset = []
        replyWith(mocks.provider, fail('temporary error'))

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(3)
        expect(res).toMatchObject({ type: 'fail', result: 'temporary error' })
    })
})

describe('banCharacterset retry budget', () => {
    it('returns an allowed reply after one request', async () => {
        replyWith(mocks.provider, ok(ALLOWED))

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(1)
        expect(res).toMatchObject({ type: 'success', result: ALLOWED })
    })

    it.each([0, 2])('sends requestRetrys + 1 requests when every reply is banned (requestRetrys = %i)', async (requestRetrys) => {
        mocks.db.requestRetrys = requestRetrys
        replyWith(mocks.provider, ok(BANNED))

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(requestRetrys + 1)
        expect(res.type).toBe('fail')
        expect(res.result).not.toContain(BANNED)
    })

    it('returns an allowed reply that arrives before the budget runs out', async () => {
        replyWith(mocks.provider, ok(BANNED), ok(BANNED), ok(ALLOWED))

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(3)
        expect(res).toMatchObject({ type: 'success', result: ALLOWED })
    })

    it('counts each banned reply once', async () => {
        // a banned reply counted twice would end the budget before the third request
        replyWith(mocks.provider, ok(BANNED), fail('temporary error'), ok(ALLOWED))

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(3)
        expect(res).toMatchObject({ type: 'success', result: ALLOWED })
    })

    it.each([
        ['ending on an ordinary failure', [fail('temporary error'), ok(BANNED), fail('temporary error')], 'temporary error'],
        ['ending on a banned reply', [ok(BANNED), fail('temporary error'), ok(BANNED)], undefined],
    ])('shares one budget between banned replies and ordinary failures, %s', async (_label, replies, lastResult) => {
        replyWith(mocks.provider, ...replies)

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(3)
        expect(res.type).toBe('fail')
        expect(res.result).not.toContain(BANNED)
        if (lastResult) {
            expect(res.result).toBe(lastResult)
        }
    })
})

describe('banCharacterset with fallback models', () => {
    it('moves to the next model once the budget runs out', async () => {
        mocks.db.requestRetrys = 1
        mocks.db.fallbackModels = { model: ['echo_model', 'pluginmodel:::CleanProvider'] }

        const res = await request()

        expect(echoCalls).toBe(2)
        expect(mocks.cleanProvider).toHaveBeenCalledTimes(1)
        expect(res).toMatchObject({ type: 'success', result: ALLOWED, model: 'pluginmodel:::CleanProvider' })
    })

    it('fails when the last model also returns banned replies', async () => {
        mocks.db.requestRetrys = 1
        mocks.db.fallbackModels = { model: ['echo_model', 'pluginmodel:::TestProvider'] }
        replyWith(mocks.provider, ok(BANNED))

        const res = await request()

        expect(echoCalls).toBe(2)
        expect(mocks.provider).toHaveBeenCalledTimes(2)
        expect(res.type).toBe('fail')
        expect(res.result).not.toContain(BANNED)
    })

    it.each([
        ['banned replies', ok(BANNED)],
        ['ordinary failures', fail('temporary error')],
    ])('stops at a plugin model that runs out of budget, for %s', async (_label, reply) => {
        mocks.db.requestRetrys = 1
        mocks.db.fallbackModels = { model: ['pluginmodel:::TestProvider', 'pluginmodel:::CleanProvider'] }
        replyWith(mocks.provider, reply)

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(2)
        expect(mocks.cleanProvider).not.toHaveBeenCalled()
        expect(res.type).toBe('fail')
    })
})

describe('banCharacterset cancellation', () => {
    it('stops retrying banned replies once the request is aborted', async () => {
        mocks.db.requestRetrys = 5
        let calls = 0
        mocks.provider.mockImplementation(async () => {
            calls += 1
            if (calls === 2) {
                controller.abort()
            }
            return ok(BANNED)
        })

        const res = await request()

        expect(mocks.provider).toHaveBeenCalledTimes(2)
        expect(res).toEqual({ type: 'fail', result: 'Aborted' })
    })
})
