// @vitest-environment node

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { beforeAll, expect, test, vi } from 'vitest'

vi.mock('../parser/parser.svelte', () => ({
  hasher: vi.fn(),
  risuChatParser: vi.fn(),
}))

vi.mock('../alert', () => ({
  alertConfirm: vi.fn(),
  alertError: vi.fn(),
  alertInput: vi.fn(),
  alertNormal: vi.fn(),
  alertSelect: vi.fn(),
}))

vi.mock('../globalApi.svelte', () => ({ fetchNative: vi.fn(), readImage: vi.fn() }))
vi.mock('../tokenizer', () => ({ tokenize: vi.fn() }))
vi.mock('../util', () => ({
  asBuffer: vi.fn(),
  getPersonaPrompt: vi.fn(),
  getUserIcon: vi.fn(),
  getUserName: vi.fn(),
}))

vi.mock('../storage/database.svelte', () => ({
  getCurrentCharacter: vi.fn(() => ({})),
  getCurrentChat: vi.fn(() => ({ message: [] })),
  getDatabase: vi.fn(() => ({ characters: [] })),
  setDatabase: vi.fn(),
}))

vi.mock('../stores.svelte', () => ({
  DBState: { db: {} },
  ReloadChatPointer: { update: vi.fn() },
  ReloadGUIPointer: { update: vi.fn() },
  selectedCharID: { subscribe: (run: (value: number) => void) => (run(0), () => undefined) },
}))

vi.mock('./modules', () => ({
  getModuleLorebooks: vi.fn(() => []),
  getModuleTriggers: vi.fn(() => []),
}))

vi.mock('./files/inlays', () => ({ getInlayAsset: vi.fn(), writeInlayImage: vi.fn() }))
vi.mock('./lorebook.svelte', () => ({ loadLoreBookV3Prompt: vi.fn() }))
vi.mock('./memory/hypamemory', () => ({ HypaProcesser: vi.fn() }))
vi.mock('./request/request', () => ({ requestChatData: vi.fn() }))
vi.mock('./stableDiff', () => ({ generateAIImage: vi.fn() }))

let runScripted: typeof import('./scriptings').runScripted
let runLuaEditTrigger: typeof import('./scriptings').runLuaEditTrigger

beforeAll(async () => {
  const jsonLua = await readFile(resolve(process.cwd(), 'public/lua/json.lua'), 'utf8')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(jsonLua, { status: 200 })))
  const scriptings = await import('./scriptings')
  runScripted = scriptings.runScripted
  runLuaEditTrigger = scriptings.runLuaEditTrigger
})

test('does not stop generation when setStateChanged is a no-op', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        return setStateChanged(id, "unchanged", "value")
      end
    `,
    {
      char: {} as never,
      chat: { message: [] } as never,
      setVar: () => false,
      getVar: () => 'null',
      mode: 'start',
    }
  )

  expect(result.stopSending).toBe(false)
  expect(result.res).toBeNull()
})

test('applies stopChat only to the current call when reusing a Lua engine', async () => {
  const code = `
    local calls = 0
    function onStart(id)
      calls = calls + 1
      if calls == 2 or calls == 3 then
        stopChat(id)
      end
      return calls
    end
  `
  for (const [index, expected] of [false, true, true, false].entries()) {
    const result = await runScripted(code, {
      char: {} as never,
      chat: { message: [] } as never,
      mode: 'start',
    })
    expect(result.res).toBe(index + 1)
    expect(result.stopSending).toBe(expected)
  }
})

test('keeps explicit false as the generation stop signal', async () => {
  const result = await runScripted('function onStart() return false end', {
    char: {} as never,
    chat: { message: [] } as never,
    mode: 'start',
  })

  expect(result.res).toBe(false)
  expect(result.stopSending).toBe(true)
})

test.each(['editDisplay', 'editInput', 'editOutput', 'editRequest'])('skips %s without listeners after initializing the script once', async (mode) => {
  const getVar = vi.fn(() => 'initialized')
  const code = `
    getChatVar('', 'initialization')
    json.decode = function() error('Unexpected listener dispatch') end
    json.encode = function() error('Unexpected listener dispatch') end
  `
  const data = mode === 'editRequest' ? [{ content: 'hello', role: 'user' as const }] : 'hello'

  for (let index = 0; index < 2; index++) {
    const result = await runScripted(code, {
      char: {} as never,
      chat: { message: [] } as never,
      data,
      getVar,
      meta: {},
      mode,
    })

    expect(result.res).toBe(data)
    expect(result.stopSending).toBe(false)
  }
  expect(getVar).toHaveBeenCalledExactlyOnceWith('initialization')
})

test.each(['editDisplay', 'editInput', 'editOutput', 'editRequest'])('executes registered %s listeners', async (mode) => {
  const result = await runScripted(`
    local event = '${mode}'
    listenEdit(event, function(id, value, meta)
      return value .. meta.suffix
    end)
  `, {
    char: {} as never,
    chat: { message: [] } as never,
    data: 'hello',
    meta: { suffix: ' world' },
    mode,
  })

  expect(result.res).toBe('hello world')
})

test('clears listener registration when script replacement recreates the engine', async () => {
  const options = {
    char: {} as never,
    chat: { message: [] } as never,
    data: 'original',
    mode: 'editDisplay',
  }
  const registered = await runScripted(`
    listenEdit('editDisplay', function() return 'edited' end)
  `, options)
  expect(registered.res).toBe('edited')

  const unregistered = await runScripted(`
    json.decode = function() error('Stale listener registration') end
  `, options)
  expect(unregistered.res).toBe('original')
})

test('tracks a listener registered after initialization', async () => {
  let register: () => void = () => { throw new Error('Missing registration callback') }
  const code = `
    getChatVar('', function()
      listenEdit('editDisplay', function(id, value) return value .. ' edited' end)
    end)
  `
  const options = {
    char: {} as never,
    chat: { message: [] } as never,
    data: 'original',
    getVar: vi.fn((callback: unknown) => {
      register = callback as () => void
      return ''
    }),
    mode: 'editDisplay',
  }

  const before = await runScripted(code, options)
  expect(before.res).toBe('original')
  register()
  const after = await runScripted(code, options)
  expect(after.res).toBe('original edited')
})

test('setFullChat preserves message metadata on an identity round-trip', async () => {
  const message = [
    {
      role: 'user',
      data: 'hello',
      chatId: 'id-user',
      time: 100,
      name: 'alice',
      otherUser: true,
    },
    {
      role: 'char',
      data: 'hi',
      chatId: 'id-char',
      time: 200,
      saying: 'char-a',
      generationInfo: { generationId: 'gen-1', model: 'model-x' },
      promptInfo: { promptText: [] },
    },
  ]

  const result = await runScripted(
    `
      function onStart(id)
        setFullChat(id, getFullChat(id))
      end
    `,
    {
      char: {} as never,
      chat: { message: structuredClone(message) } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual(message)
})

test('setFullChat matches messages by chatId and only overwrites role and data', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        local chat = getFullChat(id)
        chat[1].data = "edited"
        chat[2].role = "user"
        chat[2].time = 999
        table.insert(chat, 1, { role = "char", data = "prepended" })
        setFullChat(id, chat)
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'user', data: 'first', chatId: 'id-1', time: 1 },
          { role: 'char', data: 'second', chatId: 'id-2', time: 2, generationInfo: { generationId: 'gen-2' } },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'char', data: 'prepended' },
    { role: 'user', data: 'edited', chatId: 'id-1', time: 1 },
    { role: 'user', data: 'second', chatId: 'id-2', time: 2, generationInfo: { generationId: 'gen-2' } },
  ])
})

test('setFullChat drops messages that are no longer present and does not alias duplicated chatIds', async () => {
  const result = await runScripted(
    `
      function onStart(id)
        local chat = getFullChat(id)
        table.remove(chat, 1)
        table.insert(chat, { role = chat[1].role, data = "copy", chatId = chat[1].chatId })
        setFullChat(id, chat)
      end
    `,
    {
      char: {} as never,
      chat: {
        message: [
          { role: 'user', data: 'first', chatId: 'id-1', time: 1 },
          { role: 'char', data: 'second', chatId: 'id-2', time: 2 },
        ],
      } as never,
      mode: 'start',
    }
  )

  expect(result.chat.message).toEqual([
    { role: 'char', data: 'second', chatId: 'id-2', time: 2 },
    { role: 'char', data: 'copy' },
  ])
  expect(result.chat.message[0]).not.toBe(result.chat.message[1])
})

// the character's triggers are saved data: writing into them on every render marks the save changed
test('runLuaEditTrigger leaves the character trigger objects untouched', async () => {
  const trigger = { comment: '', type: 'manual', conditions: [], effect: [] }
  const char = { type: 'character', lowLevelAccess: true, triggerscript: [trigger] }

  const result = await runLuaEditTrigger(char as never, 'editdisplay', 'hello')

  expect(result).toBe('hello')
  expect(trigger).toEqual({ comment: '', type: 'manual', conditions: [], effect: [] })
})

test('getCharacterFirstMessage returns alternate greetings by index', async () => {
  const { DBState } = await import('../stores.svelte')
  DBState.db = {
    characters: [{ firstMessage: 'first', alternateGreetings: ['alt 0', 'alt 1'] }],
  } as never

  const run = async (call: string) =>
    (await runScripted(`function onStart(id) return ${call} end`, {
      char: {} as never,
      chat: { message: [] } as never,
      mode: 'start',
    })).res

  expect(await run('getCharacterFirstMessage(id)')).toBe('first')
  expect(await run('getCharacterFirstMessage(id, -1)')).toBe('first')
  expect(await run('getCharacterFirstMessage(id, 1)')).toBe('alt 1')
  expect(await run('getCharacterFirstMessage(id, 5)')).toBe('')
})

test('getCharacterLastMessage falls back to the greeting selected in the chat', async () => {
  const { getDatabase } = await import('../storage/database.svelte')
  vi.mocked(getDatabase).mockReturnValue({
    characters: [{ firstMessage: 'first', alternateGreetings: ['alt 0', 'alt 1'] }],
  } as never)

  const result = await runScripted('function onStart(id) return getCharacterLastMessage(id) end', {
    char: {} as never,
    chat: { message: [{ role: 'user', data: 'hi' }], fmIndex: 1 } as never,
    mode: 'start',
  })

  expect(result.res).toBe('alt 1')
})
