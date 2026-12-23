import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writable } from 'svelte/store'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { LLMFlags, LLMFormat } from '../../../model/types'
import { risuChatParser, risuUnescape } from '../../parser.svelte'
import { initRapidCBS, isRapidCBSReady, resetRapidCBSForTesting } from '../../rapidcbs'

const state = vi.hoisted(() => ({
  db: {} as any,
  modules: [] as any[],
  moduleLorebooks: [] as any[],
  triggerId: null as string | null,
}))

vi.mock(
  import('../../../storage/database.svelte'),
  () =>
    ({
      appVer: '2026.12.1',
      getCurrentCharacter: () => state.db.characters?.[0],
      getCurrentChat: () => state.db.characters?.[0]?.chats?.[0],
      getDatabase: () => state.db,
    }) as typeof import('../../../storage/database.svelte'),
)

vi.mock(import('../../../globalApi.svelte'), () => ({
  aiWatermarkingLawApplies: () => false,
  getFileSrc: () => Promise.resolve(''),
}))

vi.mock(import('../../../process/modules'), () => ({
  getModules: () => state.modules,
  getModuleLorebooks: () => state.moduleLorebooks,
  getModuleAssets: () => [],
}))

vi.mock(import('../../../model/modellist'), () => ({
  getModelInfo: (id: string) => ({
    id,
    shortName: 'TestShort',
    name: 'Test Full Model',
    internalID: 'test-internal',
    format: LLMFormat.Anthropic,
    provider: 1,
    tokenizer: 2,
    flags: [LLMFlags.hasPrefill],
    parameters: [],
  }),
}))

vi.mock(import('../../../stores.svelte'), () => {
  const triggerStore = writable<string | null>(null)
  return {
    DBState: {
      get db() {
        return state.db
      },
    },
    selIdState: {
      selId: 0,
    },
    selectedCharID: writable(0),
    CurrentTriggerIdStore: triggerStore,
  } as unknown as typeof import('../../../stores.svelte')
})

import { CurrentTriggerIdStore } from '../../../stores.svelte'

function createMockDb() {
  return {
    username: 'Alice',
    personaPrompt: 'Persona for {{user}}',
    mainPrompt: 'Main {{char}}',
    jailbreak: 'JB {{user}}',
    globalNote: 'GN {{char}}',
    jailbreakToggle: true,
    aiModel: 'claude-3-5-sonnet',
    subModel: 'gpt-4o-mini',
    maxContext: 128000,
    language: 'en',
    useLegacyCBS: false,
    templateDefaultVariables: 'tplDef=fromTpl',
    globalChatVariables: {
      g1: 'globalVal',
      toggle_flagA: '1',
    },
    promptTemplate: [
      { type: 'authornote', defaultText: 'Default AN for {{user}}' },
    ],
    characters: [
      {
        type: 'character',
        chaId: 'char-uuid-1',
        name: 'Bob',
        nickname: 'Bobby',
        desc: 'Desc of {{char}}',
        personality: 'Kind to {{user}}',
        scenario: 'Cafe with {{user}}',
        exampleMessage: '{{user}}: hi\n{{char}}: hello',
        firstMessage: 'Welcome {{user}}!',
        alternateGreetings: ['Alt greeting {{user}}!'],
        defaultVariables: 'defVar=defaultVal\nresetMe=fallbackVal',
        emotionImages: [['happy', 'happy.png'], ['sad', 'sad.png']],
        additionalAssets: [['bg1', 'bg1.png', 'png'], ['bg2', 'bg2.png', 'png']],
        prebuiltAssetCommand: true,
        prebuiltAssetExclude: ['bg2.png'],
        globalLore: [{ key: 'k1', content: 'charLore' }],
        chatPage: 0,
        chats: [
          {
            id: 'chat-uuid-1',
            fmIndex: -1,
            note: '',
            scriptstate: {} as Record<string, string>,
            localLore: [{ key: 'k2', content: 'chatLore' }],
            message: [
              { role: 'user', data: 'Hello {{char}}', time: 1700000000000 },
              { role: 'char', data: 'Hi {{user}}', time: 1700000060000 },
            ],
          },
        ],
      },
    ],
  }
}

const wasmPath = resolve(process.cwd(), 'node_modules/@panpka/rapidcbs/dist/rcbs.wasm')

beforeAll(async () => {
  const bytes = readFileSync(wasmPath)
  const ok = await initRapidCBS(bytes)
  expect(ok).toBe(true)
  expect(isRapidCBSReady()).toBe(true)
})

afterAll(() => {
  resetRapidCBSForTesting()
})

beforeEach(() => {
  state.db = createMockDb()
  state.modules = [
    {
      namespace: 'modA',
      assets: [['modImg', 'modImg.png', 'png']],
    },
  ]
  state.moduleLorebooks = [{ key: 'k3', content: 'modLore' }]
  CurrentTriggerIdStore.set('btn-123')
})

describe('RapidCBS integration', () => {
  test('renders basic macros, tavern tags, and consistent char mode', () => {
    expect(risuChatParser('Hello {{user}}, I am {{char}} (<user>/<char>/<bot>)')).toBe(
      'Hello Alice, I am Bobby (Alice/Bobby/Bobby)',
    )
    expect(risuChatParser('{{user}} & {{char}}', { consistantChar: true })).toBe(
      'username & botname',
    )
  })

  test('renders nested prompt tags inside WASM without re-entrancy errors', () => {
    expect(risuChatParser('{{persona}} | {{description}} | {{personality}} | {{scenario}}')).toBe(
      'Persona for Alice | Desc of Bobby | Kind to Alice | Cafe with Alice',
    )
    expect(risuChatParser('{{main_prompt}} | {{jb}} | {{global_note}} | {{author_note}}')).toBe(
      'Main Bobby | JB Alice | GN Bobby | Default AN for Alice',
    )
    state.db.characters[0].chats[0].note = 'Custom AN for {{char}}'
    expect(risuChatParser('{{author_note}}')).toBe('Custom AN for Bobby')
  })

  test('handles chat variables (runVar, rmVar, keep, default fallback, global vars)', () => {
    expect(risuChatParser('{{setvar::a::10}}{{getvar::a}}')).toBe('{{setvar::a::10}}null')
    expect(risuChatParser('{{setvar::a::10}}{{getvar::a}}', { rmVar: true })).toBe('null')

    expect(
      risuChatParser(
        '{{setvar::a::10}}{{addvar::a::5}}{{setdefaultvar::a::99}}{{setdefaultvar::b::42}}{{getvar::a}},{{getvar::b}}',
        { runVar: true },
      ),
    ).toBe('15,42')

    expect(risuChatParser('{{getvar::defVar}},{{getvar::tplDef}},{{getglobalvar::g1}}')).toBe(
      'defaultVal,fromTpl,globalVal',
    )

    // Clearing a variable with {{setvar::k}} falls back to defaultVariables
    expect(
      risuChatParser('{{setvar::resetMe::override}}{{setvar::resetMe}}{{getvar::resetMe}}', {
        runVar: true,
      }),
    ).toBe('fallbackVal')
  })

  test('applies panpka mode fixes (lazy #when, opaque #pure, no __proto__ leak, ms timestamps)', () => {
    // Lazy #when skips untaken :else branch
    expect(
      risuChatParser('{{#when::1}}{{settempvar::x::a}}{{:else}}{{settempvar::x::b}}{{/when}}{{tempvar::x}}'),
    ).toBe('a')

    // #pure does not expand call::
    expect(risuChatParser('{{#func f}}hi{{/func}}{{#pure}}{{call::f}}{{/pure}}')).toBe('{{call::f}}')

    // No Object.prototype leak
    expect(risuChatParser('{{tempvar::toString}}')).toBe('')
    expect(risuChatParser('{{settempvar::__proto__::ok}}{{tempvar::__proto__}}')).toBe('ok')

    // Millisecond timestamp in {{date}} is not divided by 1000 (2023-11-14/15 depending on local TZ)
    expect(risuChatParser('{{date::YYYY::1700000000000}}')).toBe('2023')
  })

  test('handles chat history, roles, conditions, metadata, modules, lorebooks, and assets', () => {
    expect(risuChatParser('{{isfirstmsg}}|{{role}}', { cbsConditions: { firstmsg: true } })).toBe('1|char')
    expect(risuChatParser('{{role}}', { cbsConditions: { chatRole: 'system' } })).toBe('system')
    expect(risuChatParser('{{chat_index}}|{{lastmessageid}}|{{lastmessage}}', { chatID: 1 })).toBe(
      '1|1|Hi {{user}}',
    )
    expect(risuChatParser('{{previous_user_chat}}|{{previous_char_chat}}', { chatID: 1 })).toBe(
      'Hello {{char}}|Welcome {{user}}!',
    )
    expect(risuChatParser('{{trigger_id}}')).toBe('btn-123')
    expect(risuChatParser('{{metadata::version}}|{{metadata::major}}|{{metadata::modelshortname}}|{{prefillsupported}}')).toBe(
      '2026.12.1|2026|TestShort|1',
    )
    expect(risuChatParser('{{module_enabled::modA}}|{{module_enabled::missing}}')).toBe('1|0')
    expect(JSON.parse(risuChatParser('{{module_assetlist::modA}}'))).toEqual(['modImg'])
    expect(JSON.parse(risuChatParser('{{emotionlist}}'))).toEqual(['happy', 'sad'])
    expect(JSON.parse(risuChatParser('{{assetlist}}'))).toEqual(['bg1', 'bg2'])
    expect(JSON.parse(risuChatParser('{{chardisplayasset}}'))).toEqual(['bg1'])
    expect(JSON.parse(risuChatParser('{{lorebook}}')).length).toBe(3)
    expect(JSON.parse(risuChatParser('{{messageunixtimearray}}'))).toEqual(['1700000000000', '1700000060000'])

    const hist = JSON.parse(risuChatParser('{{history}}'))
    expect(hist.length).toBe(3)
    expect(JSON.parse(hist[0]).data).toBe('Welcome Alice!')
    expect(JSON.parse(hist[1]).data).toBe('Hello Bobby')
    expect(JSON.parse(hist[2]).data).toBe('Hi Alice')
  })

  test('supports #escape and #puredisplay identically', () => {
    expect(risuUnescape(risuChatParser('{{#escape}}{{user}}{{/}}'))).toBe('{{user}}')
    expect(risuChatParser('{{#puredisplay}}{{user}}{{/}}')).toBe('\\{\\{user\\}\\}')
  })

  test('handles #if, #when operators, #each, #code, and string builtins through WASM', () => {
    expect(risuChatParser('{{#if 1}}ok{{/}} {{#if_pure 1}}  x  {{/}}')).toBe('ok   x  ')
    expect(risuChatParser('{{#when::toggle::flagA}}on{{:else}}off{{/}}')).toBe('on')
    expect(risuChatParser('{{#when::5::>::3::and::a::is::a}}yes{{/}}')).toBe('yes')
    expect(risuChatParser('{{#each [1, 2, 3] as n}}{{slot::n}}-{{/}}')).toBe('1-2-3-')
    expect(risuChatParser('{{#code}}a\\nb{{/}}')).toBe('a\nb')
    expect(risuChatParser('{{replace::Hello World::o::0}}|{{reverse::abc}}|{{length::hello}}')).toBe(
      'Hell0 W0rld|cba|5',
    )
  })

  test('honors db.useLegacyCBS toggle to route back to legacy JS parser', () => {
    const template = '{{#when::1}}{{settempvar::x::a}}{{:else}}{{settempvar::x::b}}{{/when}}{{tempvar::x}}'
    expect(risuChatParser(template)).toBe('a')

    state.db.useLegacyCBS = true
    // Legacy JS parser evaluates both arms eagerly
    expect(risuChatParser(template)).toBe('b')
  })

  test('falls back to legacy JS parser cleanly when RapidCBS is not initialized', async () => {
    expect(resetRapidCBSForTesting()).toBe(true)
    expect(isRapidCBSReady()).toBe(false)

    expect(risuChatParser('Hello {{user}}')).toBe('Hello Alice')

    // Re-init for any subsequent tests
    const bytes = readFileSync(wasmPath)
    expect(await initRapidCBS(bytes)).toBe(true)
  })
})
