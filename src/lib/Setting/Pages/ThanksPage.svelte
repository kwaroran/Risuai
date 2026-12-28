<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import { SearchIcon, XIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { openURL } from "src/ts/globalApi.svelte";
    import { createDrawQueue } from "src/ts/gui/supporterEmblem";
    import { DBState, MobileGUI } from "src/ts/stores.svelte";
    import {
        fetchSupporters,
        shuffleSupporters,
        SUPPORTER_TIERS,
        toSearchKey,
        type Supporter,
        type SupporterList,
        type SupporterOrder,
        type SupporterTier,
    } from "src/ts/supporters";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import IrisImage from "../../../etc/Airisu.webp";
    import SupporterEmblem from "./Thanks/SupporterEmblem.svelte";

    const PATREON_URL = "https://www.patreon.com/RisuAI";
    const ADD_NAME_URL = "https://sv.risuai.xyz/patreon";

    /** The scrolling panel of Settings.svelte this page is shown in */
    const SCROLLER = ".rs-setting-cont-4";
    /** Matches the container queries below */
    const NARROW_WIDTH = 480;
    /** Two rows of emblems */
    const WALL_SIZE = { wide: 26, narrow: 14 };
    const MAX_RESULTS = 60;
    const MAX_NAME_LENGTH = 24;

    const words = language.supporterPage;

    let list = $state.raw<SupporterList | null>(null);
    let order = $state.raw<SupporterOrder | null>(null);
    let failed = $state(false);

    let query = $state("");
    let expanded = $state<Partial<Record<SupporterTier, boolean>>>({});
    let pickedId = $state<number | null>(null);
    let card = $state.raw<{ person: Supporter; center: number; top: number; above: boolean } | null>(null);
    let stuck = $state(false);

    let pageWidth = $state(0);
    let page = $state<HTMLElement>();
    let toolsStart = $state<HTMLElement>();
    let tools = $state<HTMLElement>();
    let greetingBox = $state<HTMLElement>();

    const narrow = $derived((pageWidth || window.innerWidth) < NARROW_WIDTH);
    // On Aurora the emblems fill the top of the card and leave one tile free for the close button
    const closeTile = $derived(DBState.db.theme === "aurora" && !$MobileGUI);
    const wallSize = $derived((narrow ? WALL_SIZE.narrow : WALL_SIZE.wide) - (closeTile ? 1 : 0));

    const searchKey = $derived(toSearchKey(query));
    const typedName = $derived(query.trim().slice(0, MAX_NAME_LENGTH));
    const hits = $derived(searchKey && order ? order.all.filter((person) => person.searchKey.includes(searchKey)) : []);
    /** Who Iris thanks: the one picked, the only result, or the only exact match */
    const greeted = $derived.by(() => {
        const picked = hits.find((person) => person.id === pickedId);
        if (picked) {
            return picked;
        }
        const exact = hits.filter((person) => person.searchKey === searchKey);
        return hits.length === 1 ? hits[0] : exact.length === 1 ? exact[0] : undefined;
    });

    const queue = createDrawQueue(SCROLLER);
    onDestroy(() => queue.stop());

    async function load() {
        failed = false;
        try {
            const loaded = await fetchSupporters();
            order = shuffleSupporters(loaded, WALL_SIZE.wide);
            list = loaded;
        } catch (error) {
            console.error(error);
            failed = true;
        }
    }
    load();

    const formatCount = (count: number) => count.toLocaleString();

    function fill(text: string, slots: Record<string, string>): string {
        return text.replace(/\{(\w+)\}/g, (slot, key) => slots[key] ?? slot);
    }

    /** Lets long names break after a symbol or between two words before breaking anywhere */
    function nameParts(name: string): string[] {
        return name
            .replace(/([_.-])/g, "$1\n")
            .replace(/([a-z])([A-Z])/g, "$1\n$2")
            .split("\n");
    }

    function shownNames(names: Supporter[], of: SupporterTier): Supporter[] {
        const limits = { V: Infinity, IV: Infinity, III: narrow ? 40 : 100, II: narrow ? 40 : 60, I: 40 };
        return expanded[of] ? names : names.slice(0, limits[of]);
    }

    const getScroller = () => page?.closest(SCROLLER) ?? document.documentElement;

    // The search bar gives way to the close button only while it is stuck beside it
    $effect(() => {
        if (!toolsStart) {
            return;
        }
        const observer = new IntersectionObserver(
            ([entry]) => {
                stuck = !entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0);
            },
            { root: getScroller() },
        );
        observer.observe(toolsStart);
        return () => observer.disconnect();
    });

    /** Scrolls up when the start of the element is above the screen or behind the stuck search bar */
    function reveal(element: HTMLElement | null | undefined) {
        if (!element) {
            return;
        }
        const scroller = getScroller();
        const roof = scroller.getBoundingClientRect().top + (narrow ? 0 : (tools?.offsetHeight ?? 0)) + 16;
        const above = element.getBoundingClientRect().top - roof;
        if (above < 0) {
            scroller.scrollBy(0, above);
        }
    }

    /** What is below the search bar was just replaced, so show it from its start */
    async function onSearch() {
        pickedId = null;
        hideCard();
        if (!stuck) {
            return;
        }
        await tick();
        const scroller = getScroller();
        const above = (toolsStart?.getBoundingClientRect().top ?? 0) - scroller.getBoundingClientRect().top;
        if (above < 0) {
            scroller.scrollBy(0, above);
        }
    }

    async function pick(person: Supporter) {
        pickedId = person.id;
        await tick();
        greetingBox?.focus({ preventScroll: true });
        reveal(greetingBox);
    }

    async function toggle(of: SupporterTier, section: HTMLElement | null) {
        expanded[of] = !expanded[of];
        hideCard();
        if (!expanded[of]) {
            await tick();
            reveal(section);
        }
    }

    /** Shows the emblem and name of whoever is under the pointer */
    function showCard(event: Event) {
        const target = (event.target as Element).closest<HTMLElement>("[data-supporter]");
        const person = list?.people[Number(target?.dataset.supporter ?? -1)];
        if (!target || !person || !page) {
            return hideCard();
        }
        if (card?.person === person) {
            return;
        }
        const box = target.getBoundingClientRect();
        const frame = page.getBoundingClientRect();
        const viewport = getScroller().getBoundingClientRect();
        const above = box.top - viewport.top > viewport.bottom - box.bottom;
        card = {
            person,
            center: box.left + box.width / 2 - frame.left,
            top: (above ? box.top - 8 : box.bottom + 8) - frame.top,
            above,
        };
    }

    function hideCard() {
        card = null;
    }

    const cardEvents = {
        onpointerover: (event: PointerEvent) => {
            if (event.pointerType !== "touch") showCard(event);
        },
        onpointerleave: (event: PointerEvent) => {
            if (event.pointerType !== "touch") hideCard();
        },
        onclick: showCard,
    };
</script>

<svelte:window
    onpointerdown={(event) => {
        if (card && !(event.target as Element).closest?.("[data-supporter]")) hideCard();
    }}
    onkeydowncapture={(event) => {
        // Escape closes the card first, and the settings only when pressed again
        if (card && event.key === "Escape") {
            event.stopImmediatePropagation();
            hideCard();
        }
    }}
/>

{#snippet wrappingName(name: string)}
    {#each nameParts(name) as part, i}{#if i > 0}<wbr />{/if}{part}{/each}
{/snippet}

{#snippet greeting(line: string, name: string, note: string, canAdd: boolean)}
    <div class="greeting" bind:this={greetingBox} tabindex="-1">
        <div class="speaker">
            <span class="face"><img src={IrisImage} alt="" /></span>
            {words.iris}
        </div>
        <p>{line}</p>
        <div class="gift">
            <SupporterEmblem {name} grid preview={canAdd} />
            <div class="min-w-0">
                <b>{name}</b>
                <span class="note">{note}</span>
                {#if canAdd}
                    <Button styled="outlined" className="mt-3" onclick={() => openURL(ADD_NAME_URL)}>
                        {words.addName}
                    </Button>
                {/if}
            </div>
        </div>
    </div>
{/snippet}

<div
    class="supporters"
    class:closable={!$MobileGUI}
    style:--close-size={`${DBState.db.settingsCloseButtonSize}px`}
    bind:clientWidth={pageWidth}
>
    <div class="page" bind:this={page}>
        <header>
            <div class="title">
                <h2 class="text-2xl font-bold mt-2">{language.supporterThanks}</h2>
                <p>
                    <span class="inline-block">{language.supporterThanksDesc}</span>
                    {#if list}
                        <span class="inline-block">{fill(words.total, { count: formatCount(list.total) })}</span>
                    {/if}
                </p>
            </div>
            <div class="links">
                <Button onclick={() => openURL(PATREON_URL)}>{words.support}</Button>
                <Button styled="outlined" onclick={() => openURL(ADD_NAME_URL)}>{words.addName}</Button>
            </div>
        </header>

        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="wall" {...cardEvents}>
            {#if closeTile}
                <span class="close-tile"></span>
            {/if}
            {#if order}
                {#each order.wall.slice(0, wallSize) as person (person.id)}
                    <span data-supporter={person.id}><SupporterEmblem name={person.name} grid /></span>
                {/each}
            {:else}
                {#each { length: wallSize }}
                    <SupporterEmblem grid />
                {/each}
            {/if}
        </div>

        {#if failed}
            <div class="failed" role="alert">
                <p>{words.loadFailed}</p>
                <Button styled="outlined" onclick={load}>{words.retry}</Button>
            </div>
        {:else if !list || !order}
            <p class="sr-only" role="status">{language.loading}</p>
        {:else}
            <div bind:this={toolsStart}></div>
            <div class="tools" class:stuck bind:this={tools}>
                <div class="field">
                    <SearchIcon size={18} class="field-icon" />
                    <label class="sr-only" for="supporter-search">{words.search}</label>
                    <TextInput
                        id="supporter-search"
                        bind:value={query}
                        oninput={onSearch}
                        placeholder={narrow ? words.search : words.searchHint}
                        padding={false}
                        fullwidth
                        fullh
                        className={query ? "pl-10 pr-11" : "pl-10 pr-3"}
                    />
                    {#if query}
                        <button
                            type="button"
                            class="clear"
                            aria-label={words.clearSearch}
                            onclick={() => {
                                query = "";
                                onSearch();
                            }}><XIcon size={18} /></button
                        >
                    {/if}
                </div>
            </div>

            {#if searchKey}
                <section aria-label={words.results}>
                    <div aria-live="polite">
                        {#if greeted}
                            {@render greeting(
                                fill(words.greeting, { name: greeted.name }),
                                greeted.name,
                                `Supporter ${greeted.tier}`,
                                false,
                            )}
                        {:else if hits.length === 0}
                            {@render greeting(
                                fill(words.notFound, { name: typedName }),
                                typedName,
                                words.emblemPreview,
                                true,
                            )}
                        {/if}
                    </div>
                    {#if hits.length > 1}
                        <h3>
                            {fill(words.resultCount, { count: formatCount(hits.length) })}
                            <span class="note">{words.resultHint}</span>
                        </h3>
                        <ul class="results">
                            {#each hits.slice(0, MAX_RESULTS) as person (person.id)}
                                <li>
                                    <button
                                        type="button"
                                        aria-pressed={person === greeted}
                                        onclick={() => pick(person)}
                                    >
                                        <SupporterEmblem name={person.name} {queue} />
                                        <span class="name">{person.name}</span>
                                        <span class="note">{person.tier}</span>
                                    </button>
                                </li>
                            {/each}
                        </ul>
                        {#if hits.length > MAX_RESULTS}
                            <p class="note mt-3.5">
                                {fill(words.moreResults, { count: formatCount(hits.length - MAX_RESULTS) })}
                            </p>
                        {/if}
                    {/if}
                </section>
            {:else}
                {#each SUPPORTER_TIERS as t (t)}
                    {@const names = order.byTier[t]}
                    {@const shown = shownNames(names, t)}
                    {@const anonymous = list.counts[t] - names.length}
                    {#if list.counts[t] > 0}
                        <section>
                            <h3>Supporter {t} <span class="note">{formatCount(list.counts[t])}</span></h3>
                            {#if t === "V"}
                                <ul class="cards">
                                    {#each shown as person (person.id)}
                                        <li>
                                            <SupporterEmblem name={person.name} grid />
                                            <b>{@render wrappingName(person.name)}</b>
                                        </li>
                                    {/each}
                                </ul>
                            {:else}
                                <!-- svelte-ignore a11y_click_events_have_key_events -->
                                <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
                                <ul class="names tier-{t}" {...cardEvents}>
                                    {#each shown as person (person.id)}
                                        <li data-supporter={person.id}>
                                            {#if t === "IV" || t === "III"}
                                                <SupporterEmblem name={person.name} {queue} />
                                            {/if}
                                            <span class="name">{person.name}</span>
                                        </li>
                                    {/each}
                                </ul>
                            {/if}
                            {#if anonymous > 0 && shown.length === names.length}
                                <p class="note mt-3">{fill(words.anonymous, { count: formatCount(anonymous) })}</p>
                            {/if}
                            {#if shown.length < names.length || expanded[t]}
                                <Button
                                    styled="outlined"
                                    className="mt-4 w-full"
                                    onclick={(event) => toggle(t, event.currentTarget.closest("section"))}
                                >
                                    {expanded[t]
                                        ? words.showLess
                                        : fill(words.showMore, { count: formatCount(names.length - shown.length) })}
                                </Button>
                            {/if}
                        </section>
                    {/if}
                {/each}
            {/if}
        {/if}

        {#if card}
            <div
                class="card"
                class:above={card.above}
                style:--center={`${card.center}px`}
                style:top={`${card.top}px`}
                aria-hidden="true"
            >
                <SupporterEmblem name={card.person.name} grid />
                <div class="min-w-0">
                    <b class="line-clamp-3">{card.person.name}</b>
                    <span class="note">Supporter {card.person.tier}</span>
                </div>
            </div>
        {/if}
    </div>
</div>

<style>
    .supporters {
        /* Padding of the settings panel, which the emblems and the stuck search bar reach into */
        --pad-x: 1rem;
        --pad-top: 1.5rem;
        --muted: color-mix(in srgb, var(--risu-theme-textcolor) 85%, var(--risu-theme-bgcolor));
        --accent: var(--risu-theme-borderc);
        --line: var(--risu-theme-selected);
        --line-strong: var(--risu-theme-darkborderc);
        --raised: transparent;
        --bubble: var(--risu-theme-darkbg);
        --card-radius: var(--radius-lg);
        --inner-radius: var(--radius-sm);
        flex: none;
        container-type: inline-size;
        /* Keeps the stuck search bar below the close button of the settings */
        isolation: isolate;
    }

    .page {
        position: relative;
        display: flex;
        flex-direction: column;
        padding-bottom: 1rem;
    }

    header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: 1rem 1.5rem;
    }

    .title {
        flex: 1 1 18rem;
        min-width: 0;
    }

    .title p {
        color: var(--muted);
        word-break: keep-all;
        text-wrap: pretty;
    }

    .links {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
    }

    /* The close button of the settings lies over this corner */
    .closable .links {
        margin-top: var(--close-drop, max(0px, calc(var(--close-size) - 0.75rem)));
    }

    .page :global(.risu-btn) {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        min-height: 2.625rem;
        flex: none;
        color: var(--risu-theme-textcolor);
    }

    .wall {
        display: grid;
        grid-template-columns: repeat(13, minmax(0, 1fr));
        gap: 0.375rem;
        padding-top: 1.5rem;
    }

    .close-tile {
        grid-row: 1;
        grid-column: -2 / -1;
        aspect-ratio: 1;
    }

    .failed {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 0.75rem;
        margin-top: 1.5rem;
    }

    .tools {
        position: sticky;
        top: calc(-1 * var(--pad-top));
        z-index: 3;
        margin-inline: calc(-1 * var(--pad-x));
        padding: 1.25rem var(--pad-x) 0.75rem;
        background-color: var(--risu-theme-bgcolor);
    }

    .closable .stuck .field {
        margin-right: var(--close-room, calc(var(--close-size) + 0.25rem));
    }

    .field {
        position: relative;
        height: 2.625rem;
    }

    .field :global(.field-icon) {
        position: absolute;
        left: 0.875rem;
        top: 0;
        bottom: 0;
        margin-block: auto;
        color: var(--muted);
        pointer-events: none;
    }

    .field :global(input::placeholder) {
        color: var(--muted);
        opacity: 1;
    }

    .clear {
        position: absolute;
        right: 0;
        top: 0;
        display: grid;
        place-items: center;
        width: 2.625rem;
        height: 100%;
        color: var(--muted);
    }

    .clear:hover {
        color: var(--risu-theme-textcolor);
    }

    section {
        margin-top: 2.25rem;
    }

    .tools + section {
        margin-top: 1.25rem;
    }

    h3 {
        margin-bottom: 0.75rem;
        font-size: 1.25rem;
        font-weight: 700;
        line-height: 1.4;
    }

    .note {
        font-size: 0.875rem;
        font-weight: 400;
        color: var(--muted);
    }

    h3 .note {
        margin-left: 0.25rem;
    }

    .name {
        min-width: 0;
        overflow-wrap: anywhere;
    }

    .cards {
        --emblem-radius: var(--inner-radius);
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 0.625rem;
    }

    .cards li {
        display: flex;
        flex-direction: column;
        padding: 0.5rem 0.5rem 0;
        border: 1px solid var(--line);
        border-radius: var(--card-radius);
        background-color: var(--raised);
    }

    .cards b {
        display: grid;
        flex: 1;
        place-items: center;
        min-height: 3.125rem;
        padding: 0.5rem 0.125rem;
        font-size: 0.9375rem;
        font-weight: 600;
        line-height: 1.3;
        text-align: center;
        word-break: keep-all;
        overflow-wrap: anywhere;
    }

    .names {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 0.25rem 1rem;
        font-size: 0.875rem;
        line-height: 1.35;
    }

    .names li {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        min-width: 0;
        min-height: 1.75rem;
    }

    .names.tier-IV {
        --emblem-size: 2.625rem;
        --emblem-radius: var(--inner-radius);
        gap: 0.5rem;
        font-size: 0.9375rem;
        font-weight: 500;
    }

    .names.tier-IV li {
        padding: 0.4375rem 0.625rem 0.4375rem 0.4375rem;
        border: 1px solid var(--line);
        border-radius: var(--card-radius);
        background-color: var(--raised);
    }

    .names.tier-III {
        --emblem-size: 1.75rem;
        --emblem-radius: var(--inner-radius);
        row-gap: 0.375rem;
    }

    /* More than a thousand names when expanded, so the browser may skip them off screen */
    .names.tier-II,
    .names.tier-I {
        color: var(--muted);
        content-visibility: auto;
        contain-intrinsic-size: auto none auto 30rem;
    }

    .names.tier-II li:hover,
    .names.tier-I li:hover {
        color: var(--risu-theme-textcolor);
    }

    .greeting {
        margin-bottom: 1.75rem;
        line-height: 1.6;
        word-break: keep-all;
        overflow-wrap: anywhere;
    }

    .greeting:focus {
        outline: none;
    }

    .speaker {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-bottom: 0.375rem;
        font-size: 0.9375rem;
        font-weight: 600;
    }

    /* The picture shows all of Iris; the circle frames her face */
    .face {
        position: relative;
        flex: none;
        width: 2.25rem;
        height: 2.25rem;
        overflow: hidden;
        border-radius: 50%;
        background-color: var(--bubble);
        box-shadow: 0 0 0 1px var(--line-strong);
    }

    .face img {
        position: absolute;
        left: -0.75rem;
        top: -0.1875rem;
        width: 3.5rem;
        height: 3.5rem;
        max-width: none;
    }

    .gift {
        --emblem-size: 8rem;
        display: flex;
        align-items: center;
        gap: 1.125rem;
        width: fit-content;
        max-width: 100%;
        margin-top: 0.875rem;
        padding: 0.75rem 1.5rem 0.75rem 0.75rem;
        border-radius: var(--card-radius);
        background-color: var(--bubble);
    }

    .gift b {
        display: block;
        font-size: 1.25rem;
        font-weight: 700;
        line-height: 1.35;
    }

    .gift .note {
        display: block;
    }

    .results {
        --emblem-size: 2.25rem;
        --emblem-radius: var(--inner-radius);
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 0.5rem;
    }

    .results button {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        width: 100%;
        height: 100%;
        min-height: 3.125rem;
        padding: 0.375rem 0.875rem 0.375rem 0.375rem;
        border: 1px solid var(--line);
        border-radius: var(--card-radius);
        background-color: var(--raised);
        font-size: 0.9375rem;
        font-weight: 500;
        line-height: 1.35;
        text-align: left;
        transition:
            background-color 0.15s ease,
            border-color 0.15s ease;
    }

    .results button:hover {
        border-color: var(--line-strong);
        background-color: var(--bubble);
    }

    .results button[aria-pressed="true"] {
        border-color: var(--accent);
    }

    .results .note {
        margin-left: auto;
    }

    /* The emblem and name of whoever is under the pointer */
    .card {
        --emblem-size: 4rem;
        --width: min(14rem, 100%);
        position: absolute;
        left: clamp(0px, var(--center) - var(--width) / 2, 100% - var(--width));
        width: var(--width);
        z-index: 5;
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.625rem;
        border: 1px solid var(--line-strong);
        border-radius: var(--card-radius);
        background-color: var(--card-color, var(--risu-theme-darkbg));
        box-shadow: 0 4px 12px rgb(0 0 0 / 0.2);
        overflow-wrap: anywhere;
        pointer-events: none;
    }

    .card.above {
        transform: translateY(-100%);
    }

    .card b {
        font-size: 0.875rem;
        line-height: 1.35;
    }

    .card .note {
        display: block;
        font-size: 0.8125rem;
        line-height: 1.4;
    }

    .page :global(.risu-btn:focus-visible),
    .clear:focus-visible,
    .results button:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
    }

    /* Aurora: the emblems open the page, and surfaces come from the theme */
    :global(html.risu-aurora) .supporters {
        --pad-x: 2rem;
        --pad-top: 1.75rem;
        --accent: var(--aurora-accent);
        --line: var(--aurora-line);
        --line-strong: var(--aurora-line-strong);
        --raised: var(--aurora-raised);
        --bubble: var(--aurora-bubble);
        --card-color: var(--aurora-raised);
        --card-radius: var(--aurora-radius);
        --inner-radius: calc(0.5625rem * var(--risu-radius-scale, 1));
        --emblem-radius: calc(0.625rem * var(--risu-radius-scale, 1));
        --close-room: max(0px, calc(var(--close-size) - 0.75rem));
        --close-drop: 0px;
    }

    :global(html.risu-aurora) .wall {
        order: -1;
        margin: -1rem -1.25rem 1.5rem;
        padding-top: 0;
    }

    :global(html.risu-aurora) h2 {
        margin-top: 0;
        font-size: 1.75rem;
        line-height: 1.3;
        letter-spacing: -0.02em;
    }

    :global(html.risu-aurora) h3 {
        font-size: 1.0625rem;
        font-weight: 600;
    }

    :global(html.risu-aurora) .page :global(.risu-btn) {
        font-size: 0.9375rem;
        font-weight: 600;
    }

    :global(html.risu-aurora) .page :global(.risu-btn-primary) {
        border-color: transparent;
        background-color: var(--risu-theme-textcolor);
        color: var(--risu-theme-bgcolor);
    }

    :global(html.risu-aurora) .page :global(.risu-btn-primary:hover) {
        background-color: color-mix(in srgb, var(--risu-theme-textcolor) 86%, var(--risu-theme-bgcolor));
    }

    :global(html.risu-aurora) .names.tier-III {
        --emblem-radius: calc(0.4375rem * var(--risu-radius-scale, 1));
    }

    @container (width < 480px) {
        .wall {
            grid-template-columns: repeat(7, minmax(0, 1fr));
        }

        .closable .links {
            margin-top: 0;
        }

        .links {
            flex: 1 1 100%;
        }

        .links :global(.risu-btn) {
            flex: 1 1 auto;
            padding-inline: 0.75rem;
            white-space: nowrap;
        }

        .page :global(.risu-btn),
        .field {
            min-height: 2.75rem;
        }

        .clear {
            width: 2.75rem;
        }

        .tools {
            position: static;
            margin-inline: 0;
            padding-inline: 0;
            padding-bottom: 0.25rem;
        }

        .closable .stuck .field {
            margin-right: 0;
        }

        .cards {
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 0.5rem;
        }

        .cards li {
            padding: 0.375rem 0.375rem 0;
        }

        .cards b {
            font-size: 0.875rem;
        }

        .names {
            grid-template-columns: repeat(2, minmax(0, 1fr));
            column-gap: 0.75rem;
        }

        .names.tier-IV {
            gap: 0.5rem;
            font-size: 0.875rem;
        }

        .names.tier-II,
        .names.tier-I {
            contain-intrinsic-size: auto none auto 40rem;
        }

        .results {
            grid-template-columns: minmax(0, 1fr);
        }

        .gift {
            --emblem-size: 6.5rem;
            gap: 0.875rem;
            padding-right: 1rem;
        }

        .gift b {
            font-size: 1.125rem;
        }

        /* Aurora pads the panel for a wide screen */
        :global(html.risu-aurora) .page {
            margin-inline: -0.5rem;
        }

        :global(html.risu-aurora) .supporters .wall {
            margin-inline: -0.875rem;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .supporters button {
            transition: none;
        }
    }
</style>
