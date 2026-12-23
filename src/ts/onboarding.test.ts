// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writable } from 'svelte/store'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  createOnboarding,
  normalizeOnboarding,
  onboardingActionAttr,
  onboardingVarModeAttr,
  onboardingVarNameAttr,
  onboardingVarValueAttr,
  toggleMultipleValue,
} from './onboarding'
import { setChatVar } from './parser/chatVar.svelte'
import { parseOnboardingHTML } from './parser/parser.svelte'
import { initRapidCBS, resetRapidCBSForTesting } from './parser/rapidcbs'

vi.hoisted(() => {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query })) as any
})

const state = vi.hoisted(() => ({
  db: {} as any,
}))

vi.mock(
  import('./storage/database.svelte'),
  () =>
    ({
      appVer: '2026.12.1',
      getCurrentCharacter: () => state.db.characters?.[0],
      getCurrentChat: () => state.db.characters?.[0]?.chats?.[0],
      getDatabase: () => state.db,
    }) as typeof import('./storage/database.svelte'),
)

vi.mock(import('./globalApi.svelte'), () => ({
  aiWatermarkingLawApplies: () => false,
  getFileSrc: () => Promise.resolve(''),
}))

vi.mock(import('./stores.svelte'), () => ({
  DBState: {
    get db() {
      return state.db
    },
  },
  selIdState: { selId: 0 },
  selectedCharID: writable(0),
  CurrentTriggerIdStore: writable(null),
}))

function createMockDb(useLegacyCBS = false) {
  return {
    username: 'Alice',
    useLegacyCBS,
    globalChatVariables: {},
    templateDefaultVariables: '',
    characters: [
      {
        type: 'character',
        chaId: 'char-1',
        name: 'Bob',
        defaultVariables: 'class=warrior',
        emotionImages: [],
        additionalAssets: [],
        chatPage: 0,
        chats: [
          {
            id: 'chat-1',
            fmIndex: -1,
            scriptstate: {
              '$class': 'warrior',
            } as Record<string, string>,
            message: [],
          },
        ],
      },
    ],
  }
}

const wasmPath = resolve(process.cwd(), 'node_modules/@panpka/rapidcbs/dist/rcbs.wasm')

beforeAll(async () => {
  const ok = await initRapidCBS(readFileSync(wasmPath))
  expect(ok).toBe(true)
})

afterAll(() => {
  resetRapidCBSForTesting()
})

beforeEach(() => {
  state.db = createMockDb(false)
})

describe('onboarding schema & helpers', () => {
  test('createOnboarding preserves existing fields and initializes new optional fields', () => {
    const ob = createOnboarding()
    expect(ob.enabled).toBe(true)
    expect(ob.mode).toBe('form')
    expect(ob.questions).toEqual([])
    expect(ob.html).toBe('')
    expect(ob.fullCustomHTML).toBe(false)
    expect(ob.floatingButton).toBe(false)
    expect(ob.floatingButtonHTML).toBe('')
  })

  test('normalizeOnboarding stays backwards-compatible with older cards and preserves new fields', () => {
    const legacy = normalizeOnboarding({
      enabled: true,
      mode: 'html',
      title: 'Intro',
      html: '<div>Hi</div>',
      floatingButton: true,
    })
    expect(legacy).toBeDefined()
    expect(legacy?.fullCustomHTML).toBe(false)
    expect(legacy?.floatingButtonHTML).toBe('')
    expect(legacy?.floatingButton).toBe(true)

    const expanded = normalizeOnboarding({
      enabled: true,
      mode: 'html',
      html: '<div>Custom</div>',
      fullCustomHTML: true,
      floatingButton: true,
      floatingButtonHTML: '<button>Open</button>',
    })
    expect(expanded?.fullCustomHTML).toBe(true)
    expect(expanded?.floatingButtonHTML).toBe('<button>Open</button>')
  })

  test('toggleMultipleValue toggles values in a JSON array string', () => {
    let cur = toggleMultipleValue(undefined, 'a')
    expect(JSON.parse(cur)).toEqual(['a'])
    cur = toggleMultipleValue(cur, 'b')
    expect(JSON.parse(cur)).toEqual(['a', 'b'])
    cur = toggleMultipleValue(cur, 'a')
    expect(JSON.parse(cur)).toEqual(['b'])
  })
})

describe('parseOnboardingHTML live updates & sanitization', () => {
  const template = `
    <div class="box">
      <button ${onboardingVarNameAttr}="class" ${onboardingVarValueAttr}="mage">Mage</button>
      <button ${onboardingVarNameAttr}="tags" ${onboardingVarValueAttr}="magic" ${onboardingVarModeAttr}="toggle">Magic</button>
      <button ${onboardingActionAttr}="done" onclick="alert(1)">Finish</button>
      <script>window.pwned = true</script>
      <span>Current: {{getvar::class}}</span>
      {{#when::class::vis::mage}}<p>Mage branch</p>{{:else}}<p>Other branch</p>{{/when}}
    </div>
  `

  test('re-renders live CBS after direct setChatVar updates in RapidCBS and sanitizes XSS', async () => {
    const char = state.db.characters[0]
    const initial = await parseOnboardingHTML(template, char)
    expect(initial).toContain('Current: warrior')
    expect(initial).toContain('Other branch')
    expect(initial).not.toContain('Mage branch')

    setChatVar('class', 'mage')
    const updated = await parseOnboardingHTML(template, char)
    expect(updated).toContain('Current: mage')
    expect(updated).toContain('Mage branch')
    expect(updated).not.toContain('Other branch')

    // Preserves onboarding attributes while stripping XSS vectors
    expect(updated).toContain(`${onboardingVarModeAttr}="toggle"`)
    expect(updated).toContain(`${onboardingActionAttr}="done"`)
    expect(updated).not.toContain('<script>')
    expect(updated).not.toContain('onclick=')
  })

  test('re-renders live CBS identically in legacy JS parser', async () => {
    state.db = createMockDb(true)
    const char = state.db.characters[0]
    setChatVar('class', 'mage')
    const updated = await parseOnboardingHTML(template, char)
    expect(updated).toContain('Current: mage')
    expect(updated).toContain('Mage branch')
  })
})
