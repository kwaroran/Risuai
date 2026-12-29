<script lang="ts">
    import { untrack } from 'svelte'
    import { language } from 'src/lang'
    import { DBState } from 'src/ts/stores.svelte'
    import {
        getCachedModelGridItems,
        hasModelGridCache,
        loadModelGridItems,
        toModelGridStoredMeta,
        type ModelGridItem,
        type ModelGridStoredMeta,
    } from 'src/ts/model/modelGrid'
    import { modelGridSources, type ModelGridSourceId } from 'src/ts/model/modelGridSources'
    import ModelGrid from './ModelGrid.svelte'
    import SegmentedControl from './GUI/SegmentedControl.svelte'
    import TextInput from './GUI/TextInput.svelte'

    interface Props {
        source: ModelGridSourceId
    }

    let { source: sourceId }: Props = $props()
    let source = $derived(modelGridSources[sourceId])

    const FETCH_DEBOUNCE_MS = 400

    // Lists are replaced whole, never mutated, so skip deep proxying hundreds of items
    let items = $state.raw<ModelGridItem[]>([])
    let loading = $state(true)
    // Changes made while the list is shown are debounced, mainly for typing an API key
    let skipDebounce = true

    // Refetch when anything in cacheKey() changes; typing an API key is debounced, cache hits are not
    $effect(() => {
        if (DBState.db[source.inputModeKey] === 'manual') {
            // Switching back to the list is a click, so load it right away
            skipDebounce = true
            return
        }
        const cacheId = `${sourceId}:${source.cacheKey()}`
        const fetchItems = source.fetchItems

        // Swap a finished list in synchronously, so the previous key's list is never left selectable
        const cachedItems = getCachedModelGridItems(cacheId)
        if (cachedItems) {
            items = cachedItems
            loading = false
            skipDebounce = false
            return
        }

        // Hide the previous list behind the spinner until this key's list arrives
        loading = true
        const delay = skipDebounce || hasModelGridCache(cacheId) ? 0 : FETCH_DEBOUNCE_MS
        skipDebounce = false

        let cancelled = false
        const timer = setTimeout(async () => {
            const result = await loadModelGridItems(cacheId, fetchItems).catch((): ModelGridItem[] => [])
            if (cancelled) return
            items = result
            loading = false
        }, delay)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    })

    // Keep the meta of the configured model whenever it or the list changes. This covers models
    // picked before meta was stored, and models changed by a preset while the settings are open
    $effect(() => {
        if (loading || DBState.db[source.inputModeKey] === 'manual') return
        const modelId = DBState.db[source.modelKey]
        const item = items.find((entry) => entry.id === modelId)
        if (item) untrack(() => setStoredMeta(toModelGridStoredMeta(modelId, item.meta)))
    })

    /** Keeps what the list reports about the chosen model, which getModelInfo applies */
    function setStoredMeta(stored: ModelGridStoredMeta | null) {
        DBState.db.modelGridMeta ??= {}
        // Read it back so writes go through the state proxy, not the raw object
        const all = DBState.db.modelGridMeta
        const current = all[sourceId]
        if (stored === null) {
            if (current) delete all[sourceId]
            return
        }
        if (current?.model === stored.model && current.imageInput === stored.imageInput && current.tokenizer === stored.tokenizer) return
        all[sourceId] = stored
    }

    function onManualInput() {
        DBState.db[source.nameKey] = ''
        setStoredMeta(null)
        source.onModelChange?.()
    }

    function onGridSelect(id: string, displayName: string) {
        DBState.db[source.nameKey] = displayName
        // Pinned entries are not in the list, so they keep no meta
        setStoredMeta(toModelGridStoredMeta(id, items.find((item) => item.id === id)?.meta))
        source.onModelChange?.()
    }
</script>

<span class="text-textcolor mt-4">{source.label} {language.model}</span>
<SegmentedControl
    bind:value={DBState.db[source.inputModeKey]}
    options={[
        { value: 'list', label: language.modelGridSelectFromList },
        { value: 'manual', label: language.modelGridManualInput },
    ]}
    size="md"
/>

{#if DBState.db[source.inputModeKey] === 'manual'}
    <TextInput
        marginBottom={false}
        size="sm"
        bind:value={DBState.db[source.modelKey]}
        placeholder={language.modelGridManualModelPlaceholder}
        oninput={onManualInput}
    />
{:else}
    <ModelGrid
        bind:value={DBState.db[source.modelKey]}
        {items}
        {loading}
        pinnedItems={source.pinnedItems}
        showSubBadge={source.showSubBadge?.() ?? false}
        fallbackLabel={DBState.db[source.nameKey]}
        onselect={onGridSelect}
    />
{/if}
