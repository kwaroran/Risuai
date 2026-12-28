import { expect, it, vi } from 'vitest'
import { mount, tick, unmount } from 'svelte'
import AdditionalAssetList from './AdditionalAssetList.svelte'
import { selectMultipleFile } from 'src/ts/util'

vi.mock('src/lang', () => ({ language: { search: 'Search', assetsPerPage: '{}' } }))
vi.mock('src/ts/stores.svelte', () => ({ DBState: { db: { useAdditionalAssetsPreview: false } } }))
vi.mock('src/ts/globalApi.svelte', () => ({ getFileSrc: vi.fn(), saveAsset: vi.fn() }))
vi.mock('src/ts/util', () => ({ selectMultipleFile: vi.fn(async () => []), sleep: vi.fn() }))

it('keeps the search and current page when the file picker returns no files', async () => {
    const target = document.createElement('div')
    document.body.appendChild(target)
    const assets = $state<[string, string, string][]>([['other', 'assets/other.png', 'png']])
    for (let i = 0; i < 101; i++) {
        assets.push(['icon-' + i, 'assets/' + i + '.png', 'png'])
    }
    const list = mount(AdditionalAssetList, { target, props: { assets } })
    try {
        await tick()
        const search = target.querySelector<HTMLInputElement>('input[placeholder="Search"]')!
        const firstName = () => target.querySelector<HTMLInputElement>('td input')!.value
        search.value = 'icon'
        search.dispatchEvent(new Event('input', { bubbles: true }))
        await tick()
        target.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click()
        await tick()
        expect(firstName()).toBe('icon-50')

        target.querySelector<HTMLButtonElement>('button[aria-label="Add assets"]')!.click()
        await tick()
        await tick()
        expect(selectMultipleFile).toHaveBeenCalledOnce()
        expect(search.value).toBe('icon')
        expect(firstName()).toBe('icon-50')
    } finally {
        await unmount(list)
        target.remove()
    }
})
