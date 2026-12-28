<script lang="ts">
    import {
        EMBLEM_GRID,
        drawSupporterEmblem,
        getEmblemHue,
        getSupporterEmblem,
        isEmblemDrawn,
        type DrawQueue,
    } from "src/ts/gui/supporterEmblem";

    interface Props {
        /** Leave out for an unlit tile */
        name?: string;
        /** Shows the unlit dots too, for the larger sizes */
        grid?: boolean;
        preview?: boolean;
        /** Draws the dots only once the emblem comes near the screen */
        queue?: DrawQueue;
    }

    let { name, grid = false, preview = false, queue }: Props = $props();

    let svg: SVGSVGElement;
    let near = $state(false);
    const waits = $derived(!!name && !!queue && !near && !isEmblemDrawn(name));
    const emblem = $derived.by(() => {
        if (!name || waits) return null;
        return preview ? drawSupporterEmblem(name) : getSupporterEmblem(name);
    });
    const hue = $derived(emblem?.hue ?? (name ? getEmblemHue(name) : undefined));

    $effect(() => {
        if (waits) {
            return queue?.watch(svg, () => {
                near = true;
            });
        }
    });
</script>

<svg
    bind:this={svg}
    viewBox="-7.3 -7.3 14.6 14.6"
    class:unlit={!name}
    style:--hue={hue}
    aria-hidden="true"
>
    {#if grid}
        <path class="grid" d={EMBLEM_GRID} />
    {/if}
    {#if emblem}
        <path class="dots" d={emblem.dots} />
        <path class="accents" d={emblem.accents} />
    {/if}
</svg>

<style>
    /* The page sets --emblem-size and --emblem-radius for each place an emblem is used */
    svg {
        display: block;
        flex: none;
        width: var(--emblem-size, 100%);
        aspect-ratio: 1;
        border-radius: var(--emblem-radius, var(--radius-md));
        background-color: oklch(0.5 0.14 var(--hue));
        color: #fff;
    }

    svg.unlit {
        background-color: color-mix(in srgb, var(--risu-theme-textcolor) 8%, transparent);
        color: var(--risu-theme-textcolor);
    }

    path {
        fill: none;
        stroke: currentColor;
        stroke-width: 0.92;
        stroke-linecap: round;
    }

    .grid {
        stroke-width: 0.3;
        stroke-opacity: 0.22;
    }

    .accents {
        stroke: oklch(0.84 0.11 calc(var(--hue) + 45));
    }
</style>
