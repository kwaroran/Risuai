import { mount, tick, unmount } from 'svelte'
import { expect, it, vi } from 'vitest'
import { DBState, selectedCharID } from 'src/ts/stores.svelte'
import { parseToggleSyntax } from 'src/ts/util'
import Toggles from './Toggles.svelte'

vi.mock('src/lang', () => ({ language: { localToggles: 'Local toggles' } }))
vi.mock('src/ts/process/modules', () => ({ getModuleToggles: () => '' }))
vi.mock('src/ts/util', () => ({
    parseToggleSyntax: vi.fn(() => ['text', 'select', 'check'].map(type => ({
        type, key: type, value: type, options: ['zero', 'one']
    })))
}))
vi.mock('./CustomSidebar.svelte', () => ({ default: () => {} }))
vi.mock('../UI/Accordion.svelte', () => ({ default: () => {} }))
vi.mock('../UI/GUI/TextAreaInput.svelte', () => ({ default: () => {} }))
vi.mock('src/ts/stores.svelte', async () => {
    const { writable } = await import('svelte/store')
    return {
        selectedCharID: writable(0),
        MobileGUI: writable(false),
        DBState: { db: {
            supaModelType: 'none',
            globalChatVariables: { toggle_text: 'global', toggle_select: '0', toggle_check: '0' },
            characters: [true, false].map(local => ({
                chatPage: 0,
                chats: [{
                    useLocallySetGlobalVariables: local,
                    GLGlobalVariables: local ? { toggle_text: 'local', toggle_select: '1', toggle_check: '1' } : {}
                }]
            }))
        } }
    }
})
vi.mock('src/ts/storage/database.svelte', async () => {
    const { get } = await import('svelte/store')
    const getCurrentCharacter = () => DBState.db.characters[get(selectedCharID)]
    return { getCurrentCharacter, getCurrentChat: () => {
        const char = getCurrentCharacter()
        return char.chats[char.chatPage]
    } }
})

it('refreshes values and pins between characters sharing the same toggle definitions', async () => {
    const target = document.createElement('div')
    const panel = mount(Toggles, { target, props: { chara: DBState.db.characters[0], noContainer: true } })
    try {
        await tick()
        const input = target.querySelector<HTMLInputElement>('input[type=text]')!
        for (const index of [0, 1, 0]) {
            selectedCharID.set(index)
            await tick()
            const local = index === 0
            expect(target.querySelector('input[type=text]')).toBe(input)
            expect(input.value).toBe(local ? 'local' : 'global')
            expect(target.querySelector('select')?.value).toBe(local ? '1' : '0')
            const checks = Array.from(target.querySelectorAll<HTMLInputElement>('input[type=checkbox]'))
            expect(checks.map(check => check.checked)).toEqual([local, local])
            expect(target.textContent?.match(/📌/g) ?? []).toHaveLength(local ? 3 : 0)
        }
        expect(parseToggleSyntax).toHaveBeenCalledTimes(1)
    } finally {
        await unmount(panel)
    }
})
