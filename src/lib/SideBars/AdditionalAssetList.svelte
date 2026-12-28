<script lang="ts">
    import { untrack, type Snippet } from 'svelte';
    import { ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon, PlusIcon, TrashIcon } from '@lucide/svelte';
    import { language } from 'src/lang';
    import { DBState } from 'src/ts/stores.svelte';
    import { getFileSrc, saveAsset } from 'src/ts/globalApi.svelte';
    import { selectMultipleFile, sleep } from 'src/ts/util';
    import TextInput from '../UI/GUI/TextInput.svelte';
    import NumberInput from '../UI/GUI/NumberInput.svelte';
    import SelectInput from '../UI/GUI/SelectInput.svelte';
    import OptionInput from '../UI/GUI/OptionInput.svelte';

    type Asset = [string, string, string]

    interface Props {
        assets: Asset[] | undefined;
        /** When false, adding and removing assets is disabled (e.g. group chats). */
        editable?: boolean;
        /** Called after the asset at `index` has been removed. */
        onRemove?: (index: number) => void;
        /** Extra buttons rendered next to the remove button of each row. */
        rowActions?: Snippet<[Asset]>;
    }

    let {
        assets = $bindable(),
        editable = true,
        onRemove,
        rowActions,
    }: Props = $props();

    /** Choices for the number of assets per page. 0 shows the whole list on one page. */
    const PAGE_SIZES = [50, 100, 200, 0]
    // Without a service worker each preview is a base64 string built on the main thread, so loading
    // several at once would freeze the UI.
    const PREVIEW_LOADS = navigator.serviceWorker ? 4 : 1
    const ASSET_EXTENSIONS = ['png', 'webp', 'mp4', 'mp3', 'gif', 'jpeg', 'jpg', 'ttf', 'otf', 'css', 'webm', 'woff', 'woff2', 'svg', 'avif']
    const IMAGE_EXTENSIONS = ['png', 'webp', 'jpeg', 'jpg', 'gif', 'avif', 'svg']

    let query = $state('')
    let page = $state(0)

    const pageSizeChoice = $derived(
        PAGE_SIZES.includes(DBState.db.additionalAssetsPageSize) ? DBState.db.additionalAssetsPageSize : PAGE_SIZES[0]
    )
    const pageSize = $derived(pageSizeChoice || Math.max(assets?.length ?? 0, 1))

    // Indices (into `assets`) that match the search query. Names are read untracked so that
    // renaming an asset while a search is active does not make its row vanish mid-typing;
    // the list is rebuilt when the query, the array or its length changes.
    const matched = $derived.by(() => {
        const list = assets
        const length = list?.length ?? 0
        const needle = query.trim().toLowerCase()
        return untrack(() => {
            const result: number[] = []
            for (let i = 0; i < length; i++) {
                if (!needle || (list[i]?.[0] ?? '').toLowerCase().includes(needle)) {
                    result.push(i)
                }
            }
            return result
        })
    })

    const pageCount = $derived(Math.max(1, Math.ceil(matched.length / pageSize)))
    const currentPage = $derived(Math.min(Math.max(page, 0), pageCount - 1))
    const visible = $derived(matched.slice(currentPage * pageSize, (currentPage + 1) * pageSize))

    // Value of the page number field, kept in step with the page actually shown.
    let pageField = $state(1)
    $effect.pre(() => {
        pageField = currentPage + 1
    })

    // Go back to the first page whenever another asset list (another character or module) is shown.
    let lastAssets: Asset[] | undefined = undefined
    $effect.pre(() => {
        const list = assets
        untrack(() => {
            if (lastAssets !== undefined && list !== lastAssets) {
                page = 0
                query = ''
            }
            lastAssets = list
        })
    })

    // Preview sources are resolved only for the rows on the current page, PREVIEW_LOADS at a time.
    let previewSrc: Record<string, string> = $state({})
    $effect(() => {
        if (!DBState.db.useAdditionalAssetsPreview || !assets) {
            return
        }
        const paths = visible.map((index) => assets[index]?.[1]).values()
        let cancelled = false
        untrack(() => {
            // The loops share one iterator, so each path is loaded once.
            for (let i = 0; i < PREVIEW_LOADS; i++) {
                loadPreviews(paths, () => cancelled)
            }
        })
        return () => {
            cancelled = true
        }
    })

    async function loadPreviews(paths: Iterable<string | undefined>, isCancelled: () => boolean) {
        for (const path of paths) {
            if (isCancelled()) {
                return
            }
            if (!path || previewSrc[path]) {
                continue
            }
            try {
                previewSrc[path] = await getFileSrc(path)
            } catch (error) {
                console.error(error)
            }
            // Let the browser paint and handle input before the next one.
            await sleep(0)
        }
    }

    function getExtension(asset: Asset) {
        return (asset[2] || asset[1]?.split('.').pop() || '').toLowerCase()
    }

    function goToPage(target: number) {
        if (Number.isFinite(target)) {
            page = Math.min(Math.max(Math.trunc(target), 0), pageCount - 1)
        }
        // Show the clamped page even when it equals the one already shown.
        pageField = currentPage + 1
    }

    function setPageSize(choice: number) {
        // Stay on the page that holds the first asset shown now.
        const firstShown = currentPage * pageSize
        DBState.db.additionalAssetsPageSize = choice
        page = Math.floor(firstShown / pageSize)
    }

    async function addAssets() {
        if (!editable) {
            return
        }
        const files = await selectMultipleFile(ASSET_EXTENSIONS)
        if (!files?.length) {
            return
        }
        assets ??= []
        const firstNewIndex = assets.length
        for (const file of files) {
            const extension = file.name.split('.').pop().toLowerCase()
            const path = await saveAsset(file.data, '', extension)
            assets.push([file.name, path, extension])
        }
        // New assets are appended, so clear the search and show the page where they begin.
        query = ''
        page = Math.floor(firstNewIndex / pageSize)
    }

    function removeAsset(index: number) {
        if (!editable || !assets) {
            return
        }
        assets.splice(index, 1)
        onRemove?.(index)
    }
</script>

{#snippet pager()}
    <div class="flex items-stretch justify-center gap-1 text-textcolor2 risu-icon-row risu-asset-pager">
        <button class="hover:text-textcolor disabled:opacity-40 disabled:pointer-events-none" disabled={currentPage === 0} onclick={() => goToPage(0)} aria-label="First page">
            <ChevronsLeftIcon size={20} />
        </button>
        <button class="hover:text-textcolor disabled:opacity-40 disabled:pointer-events-none" disabled={currentPage === 0} onclick={() => goToPage(currentPage - 1)} aria-label="Previous page">
            <ChevronLeftIcon size={20} />
        </button>
        <NumberInput size="sm" className="w-16 shrink-0 text-center" min={1} max={pageCount} bind:value={pageField} onChange={(e) => goToPage(parseInt(e.currentTarget.value) - 1)} />
        <span class="self-center text-sm whitespace-nowrap">/ {pageCount}</span>
        <button class="hover:text-textcolor disabled:opacity-40 disabled:pointer-events-none" disabled={currentPage >= pageCount - 1} onclick={() => goToPage(currentPage + 1)} aria-label="Next page">
            <ChevronRightIcon size={20} />
        </button>
        <button class="hover:text-textcolor disabled:opacity-40 disabled:pointer-events-none" disabled={currentPage >= pageCount - 1} onclick={() => goToPage(pageCount - 1)} aria-label="Last page">
            <ChevronsRightIcon size={20} />
        </button>
    </div>
{/snippet}

<div class="w-full max-w-full border border-selected rounded-md p-2 mt-2 risu-panel risu-asset-list">
    <div class="flex items-center gap-2">
        <TextInput size="sm" className="flex-1 min-w-0" placeholder={language.search} bind:value={query} oninput={() => { page = 0 }} />
        <span class="text-xs text-textcolor2 whitespace-nowrap">
            {#if query.trim()}
                {matched.length} / {assets?.length ?? 0}
            {:else}
                {assets?.length ?? 0}
            {/if}
        </span>
    </div>

    <!-- Depends on the whole list, not on the page count, so the size can still be changed when everything fits on one page. -->
    {#if (assets?.length ?? 0) > PAGE_SIZES[0]}
        <div class="mt-2 flex flex-wrap items-stretch justify-center gap-2">
            {@render pager()}
            <SelectInput size="sm" value={pageSizeChoice} onchange={(e) => setPageSize(Number(e.currentTarget.value))}>
                {#each PAGE_SIZES as size}
                    <OptionInput value={size}>{size ? language.assetsPerPage.replace('{}', String(size)) : language.all}</OptionInput>
                {/each}
            </SelectInput>
        </div>
    {/if}

    <table class="contain w-full max-w-full mt-2 asset-table">
        <tbody>
            <tr>
                <th class="font-medium">{language.value}</th>
                <th class="font-medium cursor-pointer w-10">
                    <button class="hover:text-green-500" onclick={addAssets} aria-label="Add assets">
                        <PlusIcon />
                    </button>
                </th>
            </tr>
            {#if !assets || assets.length === 0}
                <tr>
                    <td class="text-textcolor2" colspan="2">{language.noData}</td>
                </tr>
            {:else if visible.length === 0}
                <tr>
                    <td class="text-textcolor2" colspan="2">{language.noMatchingAssets}</td>
                </tr>
            {:else}
                {#each visible as index}
                    {@const asset = assets[index]}
                    {#if asset}
                        {@const extension = getExtension(asset)}
                        {@const src = DBState.db.useAdditionalAssetsPreview ? previewSrc[asset[1]] : undefined}
                        <tr>
                            <td class="font-medium truncate">
                                {#if DBState.db.useAdditionalAssetsPreview}
                                    <!-- Images and audio keep their space while the source is resolved, so rows do not grow after they appear. -->
                                    {#if IMAGE_EXTENSIONS.includes(extension)}
                                        <div class="w-16 h-16 m-1 rounded-md overflow-hidden bg-textcolor/5">
                                            {#if src}
                                                <img src={src} class="w-full h-full object-contain" alt={asset[0]} loading="lazy" decoding="async"/>
                                            {/if}
                                        </div>
                                    {:else if extension === 'mp3'}
                                        <div class="mt-2 mb-1 h-16">
                                            {#if src}
                                                <!-- Changing a source's src does not reload the player, so make a new one. -->
                                                {#key src}
                                                    <audio controls class="px-2 w-full h-full mx-1 rounded-md" loop><source src={src} type="audio/mpeg"></audio>
                                                {/key}
                                            {/if}
                                        </div>
                                    {:else if src && (extension === 'mp4' || extension === 'webm')}
                                        {#key src}
                                            <!-- svelte-ignore a11y_media_has_caption -->
                                            <video controls class="mt-2 px-2 w-full m-1 rounded-md"><source src={src} type={`video/${extension}`}></video>
                                        {/key}
                                    {/if}
                                {/if}
                                <TextInput fullwidth size="sm" marginBottom bind:value={assets[index][0]} placeholder="..." />
                            </td>
                            <th class="font-medium cursor-pointer w-10">
                                <button class="hover:text-blue-500" onclick={() => removeAsset(index)} aria-label="Remove asset">
                                    <TrashIcon />
                                </button>
                                {@render rowActions?.(asset)}
                            </th>
                        </tr>
                    {/if}
                {/each}
            {/if}
        </tbody>
    </table>

    {#if pageCount > 1}
        <div class="mt-2">
            {@render pager()}
        </div>
    {/if}
</div>

<style>
    .asset-table {
        table-layout: fixed;
    }

    .asset-table td {
        overflow: hidden;
        text-overflow: ellipsis;
    }

    /* Page buttons take the height of the page field next to them, so they are easy to tap
       without making the row taller. This also replaces the 2rem size that the aurora theme
       gives icon rows (both class names are needed to outrank that rule). On narrow sidebars
       they may get a little narrower, down to 1.5rem. */
    .risu-asset-pager.risu-icon-row > button {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: 0 1 1.875rem;
        min-width: 1.5rem;
        height: auto;
        padding: 0;
    }
</style>
