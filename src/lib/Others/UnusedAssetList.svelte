<script lang="ts">
    import { onDestroy } from 'svelte'
    import { SvelteSet } from 'svelte/reactivity'
    import { XIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { forageStorage, getBasename, getFileSrc } from 'src/ts/globalApi.svelte'
    import { isTauri } from 'src/ts/platform'

    interface Props {
        keys: string[]
        onclose: () => void
    }

    let { keys, onclose }: Props = $props()

    const PAGE_SIZE = 60
    const nonImageExtensions = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'mp4', 'webm', 'avi', 'm4p', 'm4v', 'mov', 'mkv']

    let displayCount = $state(PAGE_SIZE)
    let scroller: HTMLDivElement | null = $state(null)
    let loadMoreSentinel: HTMLDivElement | null = $state(null)
    const unreadable = new SvelteSet<string>()
    const objectURLs: string[] = []

    const displayed = $derived(keys.slice(0, displayCount))

    function canPreview(key: string) {
        const name = getBasename(key)
        const dot = name.lastIndexOf('.')
        return dot === -1 || !nonImageExtensions.includes(name.slice(dot + 1).toLowerCase())
    }

    // On the web, getFileSrc keeps each file in its cache or the service worker for the whole session, so read it here and revoke on close
    async function getPreviewURL(key: string) {
        if (isTauri) {
            return await getFileSrc(key)
        }
        const data = await forageStorage.getItem(key)
        if (!data) {
            return null
        }
        const url = URL.createObjectURL(new Blob([data as BlobPart]))
        objectURLs.push(url)
        return url
    }

    // Re-observing after each page fires again while the sentinel is still in view, so a tall window keeps filling
    $effect(() => {
        if (!loadMoreSentinel || displayCount >= keys.length) {
            return
        }
        const observer = new IntersectionObserver((entries) => {
            if (entries[0]?.isIntersecting) {
                displayCount += PAGE_SIZE
            }
        }, { root: scroller, rootMargin: '200px 0px' })
        observer.observe(loadMoreSentinel)
        return () => observer.disconnect()
    })

    onDestroy(() => {
        objectURLs.forEach((url) => URL.revokeObjectURL(url))
    })
</script>

<div class="fixed inset-0 z-1100 bg-black/80 flex justify-center items-start overflow-y-auto p-4">
    <div class="bg-darkbg rounded-lg w-full max-w-5xl my-4 flex flex-col max-h-[90vh]">
        <div class="flex items-center justify-between p-4 border-b border-darkborderc">
            <h1 class="text-xl font-bold text-textcolor">{language.cleanUnusedAssetsListTitle(keys.length)}</h1>
            <button class="text-textcolor2 hover:text-textcolor p-1" aria-label={language.close} onclick={onclose}>
                <XIcon />
            </button>
        </div>
        <div bind:this={scroller} class="flex-1 overflow-y-auto p-4">
            <div class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                {#each displayed as key (key)}
                    <div class="flex flex-col gap-1 min-w-0">
                        <div class="aspect-square rounded bg-black/20 flex items-center justify-center overflow-hidden">
                            {#if canPreview(key) && !unreadable.has(key)}
                                {#await getPreviewURL(key) then url}
                                    {#if url}
                                        <img
                                            alt={getBasename(key)}
                                            class="w-full h-full object-contain"
                                            loading="lazy"
                                            src={url}
                                            onerror={() => unreadable.add(key)}
                                        />
                                    {:else}
                                        <span class="text-xs text-textcolor2 p-1 text-center">{language.cleanUnusedAssetsNoPreview}</span>
                                    {/if}
                                {:catch}
                                    <span class="text-xs text-textcolor2 p-1 text-center">{language.cleanUnusedAssetsNoPreview}</span>
                                {/await}
                            {:else}
                                <span class="text-xs text-textcolor2 p-1 text-center">{language.cleanUnusedAssetsNoPreview}</span>
                            {/if}
                        </div>
                        <span class="text-xs text-textcolor2 truncate" title={getBasename(key)}>{getBasename(key)}</span>
                    </div>
                {/each}
            </div>
            {#if displayCount < keys.length}
                <div bind:this={loadMoreSentinel} class="h-8"></div>
            {/if}
        </div>
    </div>
</div>
