<script lang="ts">
    import { CheckIcon, CopyIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { openURL } from "src/ts/globalApi.svelte";
    import { isTauri } from "src/ts/platform";
    import { externalLinkConfirmStore } from "src/ts/stores.svelte";

    let dialog: HTMLDialogElement | undefined = $state()
    let copied = $state(false)

    const url = $derived(externalLinkConfirmStore.url)

    // The address split around its host, so the real destination stands out even in
    // tricks like https://trusted.com@evil.com/ where the host comes after the "@".
    const urlParts = $derived.by(() => {
        try {
            const parsed = new URL(url)
            const href = parsed.href
            const start = (parsed.username || parsed.password) ? href.indexOf('@') + 1 : parsed.protocol.length + 2
            if(!parsed.host || !href.startsWith(parsed.host, start)){
                return null
            }
            return {
                before: href.slice(0, start),
                host: parsed.host,
                after: href.slice(start + parsed.host.length),
            }
        } catch {
            return null
        }
    })

    // Same look as the outlined / primary Button component at size "sm"; native buttons are
    // needed for <form method="dialog">, value and autofocus.
    const baseClass = 'px-3 py-1 text-sm border rounded-md focus:outline-hidden focus:ring-2 focus:ring-selected transition-colors duration-200'
    const outlinedClass = `${baseClass} bg-transparent hover:bg-bgcolor border-darkborderc text-textcolor2 risu-btn risu-btn-outlined`
    const primaryClass = `${baseClass} bg-darkbutton hover:bg-selected border-darkborderc text-textcolor risu-btn risu-btn-primary`

    // Safari has no closedby, so clicking the backdrop needs a hand there.
    const needsLightDismissFallback = typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)
    let pressedOutside = false

    $effect(() => {
        if(url && dialog && !dialog.open){
            dialog.showModal()
        }
    })

    function isOutside(e: PointerEvent){
        const r = dialog.getBoundingClientRect()
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }

    function onClose(){
        externalLinkConfirmStore.url = ''
        copied = false
    }

    // Runs inside the click itself, so the popup blocker sees a user gesture; the form then closes the dialog.
    function openLink(){
        if(!url){
            return
        }
        if(isTauri){
            openURL(url)
        }
        else{
            // Same isolation the original link had: the opened page gets no handle back to Risuai.
            window.open(url, '_blank', 'noopener,noreferrer')
        }
    }

    async function copyLink(){
        try {
            await navigator.clipboard.writeText(url)
            copied = true
        } catch (error) {
            console.error(error)
        }
    }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
    bind:this={dialog}
    closedby="any"
    aria-labelledby="external-link-confirm-title"
    class="external-link-confirm m-auto p-4 w-[calc(100%-2rem)] max-w-sm bg-darkbg text-textcolor border border-darkborderc rounded-lg shadow-lg"
    onclose={onClose}
    onkeydown={(e) => {
        // The page behind a modal is inert, so its shortcuts must not fire either; the app's Escape
        // hotkey would also preventDefault the key and keep the dialog from closing.
        e.stopPropagation()
    }}
    onpointerdown={(e) => {
        if(needsLightDismissFallback){
            pressedOutside = isOutside(e)
        }
    }}
    onpointerup={(e) => {
        if(needsLightDismissFallback && pressedOutside && isOutside(e)){
            dialog.close()
        }
    }}
>
    {#if url}
        <h1 id="external-link-confirm-title" class="m-0 text-sm font-semibold text-textcolor">
            {language.externalLinkTitle}
        </h1>
        <!-- Main text colour, softened: textcolor2 is too faint to read the path on darkbg -->
        <p class="mt-2 mb-0 max-h-24 overflow-y-auto text-sm text-textcolor/75 break-all select-text">
            {#if urlParts}
                {urlParts.before}<strong class="font-semibold text-textcolor">{urlParts.host}</strong>{urlParts.after}
            {:else}
                {url}
            {/if}
        </p>
        <!-- One step quieter than the address, but still above 4.5:1 in both themes -->
        <p class="mt-2 mb-0 text-xs text-textcolor/65">{language.externalLinkDisclaimer}</p>
        <form method="dialog" class="mt-3 flex items-center gap-2">
            <button type="button" class="{outlinedClass} mr-auto px-2" title={language.copy} aria-label={language.copy} onclick={copyLink}>
                {#if copied}
                    <CheckIcon size={14} />
                {:else}
                    <CopyIcon size={14} />
                {/if}
            </button>
            <!-- Cancel is the safe choice, so it takes the initial focus -->
            <!-- svelte-ignore a11y_autofocus -->
            <button value="cancel" class={outlinedClass} autofocus>{language.cancel}</button>
            <button value="open" class={primaryClass} onclick={openLink}>{language.externalLinkOpen}</button>
        </form>
    {/if}
</dialog>

<style>
    .external-link-confirm:modal {
        /* Keeps scroll gestures in the dialog from scrolling the chat behind it */
        overscroll-behavior: contain;
    }
    .external-link-confirm::backdrop {
        background-color: rgb(0 0 0 / 0.4);
        /* ::backdrop is not a scroll container by default and would ignore overscroll-behavior */
        overflow: hidden;
        overscroll-behavior: contain;
    }
</style>
