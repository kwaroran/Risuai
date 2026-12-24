<script lang="ts" module>
    // Last parsed HTML per message (keyed by character, chat room and message chatId). A ChatBody
    // created for an already rendered message (remount on content change, edit, continue, reloadChat,
    // reloadDisplay...) shows it until its own first parse resolves, instead of rendering empty: the
    // collapsed message would break scroll anchoring and snap the chat to the bottom.
    const renderedHtmlCache = new Map<string, string>()
    const renderedHtmlCacheLimit = 100

    function rememberRenderedHtml(key: string, html: string){
        renderedHtmlCache.delete(key)
        renderedHtmlCache.set(key, html)
        if(renderedHtmlCache.size > renderedHtmlCacheLimit){
            renderedHtmlCache.delete(renderedHtmlCache.keys().next().value)
        }
    }
</script>

<script lang="ts">
    import isEqual from "lodash/isEqual"
    import { DBState } from 'src/ts/stores.svelte'
    import { sleep } from "src/ts/util"
    import { alertError } from "../../ts/alert"
    import { addMetadataToElement, getDistance, ParseMarkdown, postTranslationParse, trimMarkdown, type CbsConditions, type simpleCharacterArgument } from "../../ts/parser/parser.svelte"
    import { getLLMCache, translateHTML } from "../../ts/translator/translator"
    import { getModuleAssets } from "src/ts/process/modules";
    import { getCurrentCharacter } from "src/ts/storage/database.svelte";
    import { getFileSrc } from "src/ts/globalApi.svelte";
    import { untrack } from "svelte";

    interface Props {
        character?: simpleCharacterArgument|string|null
        firstMessage?: boolean
        idx?: number
        msgDisplay?: string
        name?: string
        role: string|null
        translated: boolean
        translating: boolean
        retranslate: boolean
        renderRevision?: number
        messageRevision?: number
        bodyRoot?: HTMLElement|null
        isStreaming?: boolean
        modelShortName: string
        renderRawStreaming?: boolean
        rawStreamingText?: string
        renderCacheKey?: string
    }

    let {
        character = null,
        idx = 0,
        firstMessage = false,
        msgDisplay,
        role,
        translated = $bindable(false),
        translating = $bindable(false),
        retranslate = $bindable(false),
        renderRevision = 0,
        messageRevision = 0,
        bodyRoot,
        isStreaming = false,
        modelShortName = '',
        renderRawStreaming = false,
        rawStreamingText = '',
        renderCacheKey = '',
    }: Props =  $props()

    // Fixed for this instance: the parent's key follows "the idx-th message of the current chat", so a
    // slow parse finishing after a chat switch or a deletion would otherwise store under another message.
    const cacheKey = untrack(() => renderCacheKey)
    // svelte-ignore non_reactive_update
    let lastParsed = (cacheKey && renderedHtmlCache.get(cacheKey)) || ''
    // Showing HTML inherited from a previous instance; nothing parsed by this instance yet
    let showingInherited = lastParsed !== ''
    let lastCharArg:string|simpleCharacterArgument = null
    let lastChatId = -10
    let lastRenderedRevision: number | null = null
    // Message text and streaming state the auto-translation decision was made for
    let lastDecisionRevision = 0
    let lastDecisionStreaming = false
    // svelte-ignore non_reactive_update
    let leavingRawStreaming = false
    // A slower parse of older text must not override a newer one
    let parseRequestId = 0
    // The run that set `translating`; an older run finishing later must not clear it
    let translatingParseId = 0

    function getCbsCondition(){
        try{
            const cbsConditions:CbsConditions = {
                firstmsg: firstMessage ?? false,
                chatRole: role,
            }
            return cbsConditions
        }
        catch(e){
            return {
                firstmsg: firstMessage ?? false,
                chatRole: null,
            }
        }
    }

    let shouldRenderRawStreaming = $derived(renderRawStreaming && !translated && !retranslate)

    // A newer run can start while this one awaits: change shared state only after a stale() check
    const markParsing = async (data: string, charArg: string | simpleCharacterArgument, chatID: number, requestedRevision: number, tries?:number, retryOf?:number) => {
        // track 'translated' and 'retranslate' state
        translated;
        retranslate;
        const parseId = retryOf ?? ++parseRequestId
        const stale = () => parseId !== parseRequestId
        const revision = messageRevision
        const preservePendingContent = showingInherited || leavingRawStreaming || (lastRenderedRevision !== null && requestedRevision !== lastRenderedRevision)
        let lastParsedQueue = ''
        let keptPrevious = false
        let mode = 'notrim' as const
        try {
            // A message whose text is replaced in place gets a new decision, as a remount would give it.
            // Text that only shows differently (a CBS variable, say) keeps the current one.
            if((!isEqual(lastCharArg, charArg)) || (chatID !== lastChatId) || (isStreaming !== lastDecisionStreaming) || (revision !== lastDecisionRevision)){
                lastParsedQueue = ''
                let translateText = false
                try {
                    if(DBState.db.autoTranslate && !isStreaming){
                        if(DBState.db.autoTranslateCachedOnly && DBState.db.translatorType === 'llm'){
                            const cache = DBState.db.translateBeforeHTMLFormatting
                            ? await getLLMCache(data)
                            : !DBState.db.legacyTranslation
                            ? await getLLMCache(await ParseMarkdown(data, charArg, 'pretranslate', chatID, getCbsCondition()))
                            : await getLLMCache(await ParseMarkdown(data, charArg, mode, chatID, getCbsCondition()))
                  
                            translateText = cache !== null
                            if(stale()){
                                return lastParsed
                            }
                        }
                        else{
                            translateText = true
                        }
                    }
                    // Recorded only now: a run that returned above must not look decided
                    const decidedStreaming = isStreaming
                    lastCharArg = charArg
                    lastChatId = chatID
                    lastDecisionRevision = revision
                    lastDecisionStreaming = decidedStreaming

                    const lastTranslated = translated

                    setTimeout(() => {
                        // Skip it if a newer decision replaced this one
                        if(lastDecisionRevision === revision && lastDecisionStreaming === decidedStreaming){
                            translated = translateText
                        }
                    }, 10)

                    // State change of `translated` triggers markParsing again,
                    // causing redundant translation attempts
                    if (lastTranslated !== translateText) {
                        // Keep what is already shown until then, instead of rendering an empty body
                        keptPrevious = true
                        lastParsedQueue = lastParsed
                        return lastParsed;
                    }
                } catch (error) {
                    console.error(error)
                }
            }
            if(!isStreaming && (retranslate || translated)){
                if (DBState.db.showTranslationLoading && !preservePendingContent) {
                    lastParsed = `<div style="display:flex;justify-content:center;align-items:center;height:48px;"><div style="animation: spin 1s linear infinite; border-radius: 50%; height: 32px; width: 32px; border: 2px solid #3b82f6; border-top: 2px solid transparent;"></div></div><style>@keyframes spin { to { transform: rotate(360deg); } }</style>`
                }

                let transResult
                
                if(DBState.db.translatorType === 'llm' && DBState.db.translateBeforeHTMLFormatting){
                    await sleep(100)
                    if(stale()){
                        return lastParsed
                    }
                    translating = true
                    translatingParseId = parseId
                    data = await translateHTML(data, false, charArg, chatID, retranslate)
                    if(translatingParseId === parseId){
                        translating = false
                    }
                    const marked = await ParseMarkdown(data, charArg, mode, chatID, getCbsCondition())
                    lastParsedQueue = marked
                    lastCharArg = charArg
                    transResult = marked
                }
                else if(!DBState.db.legacyTranslation){
                    const marked = await ParseMarkdown(data, charArg, 'pretranslate', chatID, getCbsCondition())
                    if(stale()){
                        return lastParsed
                    }
                    translating = true
                    translatingParseId = parseId
                    const translated = await postTranslationParse(await translateHTML(marked, false, charArg, chatID, retranslate))
                    if(translatingParseId === parseId){
                        translating = false
                    }
                    lastParsedQueue = translated
                    lastCharArg = charArg
                    transResult = translated
                }
                else{
                    const marked = await ParseMarkdown(data, charArg, mode, chatID, getCbsCondition())
                    if(stale()){
                        return lastParsed
                    }
                    translating = true
                    translatingParseId = parseId
                    const translated = await translateHTML(marked, false, charArg, chatID, retranslate)
                    if(translatingParseId === parseId){
                        translating = false
                    }
                    lastParsedQueue = translated
                    lastCharArg = charArg
                    transResult = translated
                }

                setTimeout(() => {
                    if(!stale()){
                        retranslate = false
                    }
                }, 10);

                return transResult
            }
            else{
                const marked = await ParseMarkdown(data, charArg, mode, chatID, getCbsCondition())
                lastParsedQueue = marked
                lastCharArg = charArg
                return marked
            }   
        } catch (error) {
            //retry
            if(tries > 2){
                const wrapped = new Error(`Error while parsing chat message: ${error?.message ?? error}`)
                if(error instanceof Error){
                    wrapped.stack = error.stack
                }
                alertError(wrapped)
                return data
            }
            if(stale()){
                return lastParsed
            }
            const retried = await markParsing(data, charArg, chatID, requestedRevision, (tries ?? 0) + 1, parseId)
            if (retried !== undefined) {
                lastParsedQueue = retried
            }
            return retried
        }
        finally{
            //since trimMarkdown is fast, we don't need to cache it
            if(!stale()){
                lastParsed = lastParsedQueue
                lastRenderedRevision = requestedRevision
                if(!keptPrevious){
                    showingInherited = false
                    leavingRawStreaming = false
                    if(cacheKey && lastParsedQueue){
                        rememberRenderedHtml(cacheKey, lastParsedQueue)
                    }
                }
            }
        }
    }

    const checkImg = () => {
        if(!DBState.db.newImageHandlingBeta || !bodyRoot){
            return
        }
        const imgs = bodyRoot.querySelectorAll('img:not([src^="data:"]):not([src^="http:"]):not([src^="https:"]):not([src^="blob:"]):not([src^="file:"]):not([src^="tauri:"]):not([src^="/sw/img/"]):not([noimage])') as NodeListOf<HTMLImageElement>
        
        if (imgs.length > 0) {
            const currentCharacter = getCurrentCharacter()
            const styl = currentCharacter.prebuiltAssetStyle
            const assets = getModuleAssets().concat(currentCharacter.additionalAssets ?? [])
            const normalizedAssets = assets.map((asset) => {
                return {
                    name: asset[0].toLocaleLowerCase(),
                    path: asset[1]
                }
            })
            const exactAssets = new Map(normalizedAssets.map((asset) => [asset.name, asset.path]))

            imgs.forEach(async (img) => {
                const name = img.getAttribute('src')?.toLocaleLowerCase() || ''
                console.log(name)

                if(
                    name.length > 200 ||
                    name.includes(':')
                ){
                    img.setAttribute('noimage', 'true')
                    return
                }
                
                const foundAsset = exactAssets.get(name)
                console.log('Checking image:', name, 'Assets:', assets)
                if(foundAsset){
                    img.classList.add('root-loaded-image')
                    img.classList.add('root-loaded-image-' + styl)
                    img.src = await getFileSrc(foundAsset)
                    return
                }

                if(name.length < 3){
                    img.setAttribute('noimage', 'true')
                    return
                }
                const prefixLoc = name.lastIndexOf('.')
                const prefix = prefixLoc > 0 ? name.substring(0, prefixLoc) : ''
                let currentDistance = 1000
                let currentFound = ''
                for(const asset of normalizedAssets){
                    if(!asset.name.startsWith(prefix)){
                        continue
                    }
                    const distance = getDistance(name, asset.name)
                    if(distance < currentDistance){
                        currentDistance = distance
                        currentFound = asset.path
                    }
                }
                if(currentFound){
                    const got = await getFileSrc(currentFound)
                    const name2 = img.getAttribute('src')?.toLocaleLowerCase() || ''
                    if(name === name2){
                        img.setAttribute('src', got)
                    }

                    if(img.classList.length === 0){
                        img.classList.add('root-loaded-image')
                        img.classList.add('root-loaded-image-' + styl)
                    }
                    img.removeAttribute('noimage')
                }
                else{
                    img.setAttribute('noimage', 'true')
                }
            })
        }
    }

    let markParsingResult = $derived.by(() => markParsing(msgDisplay, character, idx, renderRevision))

    $effect(() => {
        if(shouldRenderRawStreaming){
            leavingRawStreaming = true
            return
        }
        markParsingResult
        checkImg()
        markParsingResult.then(checkImg)
    })
</script>

<!-- Shown while 'strong' streams, and kept after it until a parse is done so the message
     does not collapse to zero height (which snaps the chat scroll to the bottom) -->
{#snippet rawText()}
    <span class="whitespace-pre-wrap">{rawStreamingText}</span>
{/snippet}

{#if shouldRenderRawStreaming}
    {@render rawText()}
{:else}
    {#await markParsingResult}
        {#if !lastParsed && leavingRawStreaming}
            {@render rawText()}
        {:else}
            {@html addMetadataToElement(trimMarkdown(lastParsed), modelShortName)}
        {/if}
    {:then md}
        {#if !md && leavingRawStreaming}
            {@render rawText()}
        {:else}
            {@html addMetadataToElement(trimMarkdown(md), modelShortName)}
        {/if}
    {/await}
{/if}
