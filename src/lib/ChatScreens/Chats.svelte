<script lang="ts">
    import type { character, groupChat, Message, StreamingDisplayOptimizationMode } from 'src/ts/storage/database.svelte';
    import { mount, onDestroy, unmount } from 'svelte';
    import Chat from './Chat.svelte';
    import { getCharImage } from 'src/ts/characters';
    import { createSimpleCharacter, DBState, selectedCharID, ReloadChatPointer } from 'src/ts/stores.svelte';
    import { chatFoldedStateMessageIndex } from 'src/ts/globalApi.svelte';
    import { get } from 'svelte/store';
    import { doingChat } from 'src/ts/process/index.svelte';
    
    const getCurrentChatRoomId = () => {
        const charId = get(selectedCharID);
        if (charId < 0) return null;
        const char = DBState.db.characters[charId];
        if (!char) return null;
        return char.chats?.[char.chatPage]?.id ?? null;
    };

    let {
        messages,
        currentCharacter,
        onReroll,
        unReroll,
        currentUsername,
        userIcon,
        loadPages,
        userIconPortrait,
        hasNewUnreadMessage = $bindable(false)
    }:{
        messages: Message[]
        currentCharacter: character|groupChat
        onReroll: () => void
        unReroll: () => void
        currentUsername: string
        userIcon: string
        loadPages: number
        userIconPortrait?: boolean
        hasNewUnreadMessage?: boolean
    } = $props();

    let chatBody: HTMLDivElement;
    let hashes: Set<number> = new Set();
    type ChatInstance = {
        updateStreamingDisplay?: (state: {
            isOptimizedStreamingMessage: boolean
            streamingOptimizationMode: StreamingDisplayOptimizationMode
            rawStreamingText: string
            message?: string
            isStreaming?: boolean
        }) => void
    }
    let mountInstances: Map<number, ChatInstance> = new Map();
    // The message being generated. Its hash changes with its content (every chunk, or once at the end
    // when streaming display optimization is on, or when an output trigger rewrites a non-streamed
    // reply), but remounting it re-creates its DOM, which loses the browser's scroll anchor (and in
    // 'strong' mode renders it empty until parsed), so the view moves or snaps to the bottom. So a hash
    // change of this message updates the mounted instance in place instead, until the generation
    // (including post-processing) has finished. Only an instance mounted during this generation is
    // used: one that was on screen before it (the message a continue streams into) is remounted
    // instead, so nothing set on it before (translation, an open editor) stays.
    let streamTarget: { roomId: string | null, index: number, hash: number, shapeKey: string } | null = null;

    //Non-cryptographic hash function to generate a unique hash for each message
    function hashCode(str:string):number {
        let hash = 0;
        for (let i = 0, len = str.length; i < len; i++) {
            let chr = str.charCodeAt(i);
            hash = (hash << 5) - hash + chr;
            hash |= 0; // Convert to 32bit integer
        }
        if(hash == 0){
            hash = 1; // Ensure hash is not zero
        }
        return hash;
    }

    const updateChatBody = () => {
        if(!chatBody){
            return
        }

        let nextHash = 0;
        let currentHashes: Set<number> = new Set();
        const charImage = getCharImage(currentCharacter.image, 'css')
        const userImage = getCharImage(userIcon, 'css')
        const simpleChar = createSimpleCharacter(currentCharacter);
        let loadStart = messages.length - 1
        let loadEnd = messages.length - loadPages
        const currentChat = currentCharacter.chats?.[currentCharacter.chatPage]
        const configuredPerformanceMode = DBState.db.streamingDisplayOptimizationMode ?? 'off';
        const performanceMode = currentChat?.isStreaming
            ? currentChat.activeStreamingDisplayOptimizationMode ?? configuredPerformanceMode
            : configuredPerformanceMode
        const activeStreamingIndex = performanceMode !== 'off' && currentChat?.isStreaming
            ? messages.length - 1
            : -1
        const chatIsStreaming = !!currentChat?.isStreaming
        const isGenerating = chatIsStreaming || get(doingChat)
        const roomId = currentChat?.id ?? null

        if(chatFoldedStateMessageIndex.index !== -1){
            loadStart = chatFoldedStateMessageIndex.index
            loadEnd = Math.max(0, chatFoldedStateMessageIndex.index - loadPages)
        }

        const reloadPointerMap = get(ReloadChatPointer);

        for(let i=loadStart ; i >= loadEnd; i--){
            if(i < 0) break; // Prevent out of bounds
            const message = messages[i];
            const messageLargePortrait = message.role === 'user' ? (userIconPortrait ?? false) : ((currentCharacter as character).largePortrait ?? false);
            const reloadPointer = reloadPointerMap[i] ?? 0;
            const isStreaming = currentChat?.isStreaming === true && i === messages.length - 1 && message.role === 'char';
            const activeStreamingMessage = i === activeStreamingIndex && message.role === 'char';
            const hashMessageData = activeStreamingMessage ? '' : message.data;
            // What Chat only reads at mount; a change here needs a remount, not an in-place update.
            // role also decides the name, icon and portrait it shows (setChatRole can change it).
            // ChatBody decides auto-translation only when it mounts, so with auto-translate on the
            // message is remounted when its streaming ends, to translate the finished reply.
            const shapeKey = (message.chatId ?? '') + i.toString() + message.role + messageLargePortrait.toString() + message.disabled?.toString() + reloadPointer.toString() + (DBState.db.autoTranslate && isStreaming).toString();
            let hashd = hashMessageData + isStreaming.toString() + shapeKey;
            const currentHash = hashCode(hashd);
            currentHashes.add(currentHash);
            let updatedInPlace = false;
            if(!hashes.has(currentHash)
                && streamTarget
                && streamTarget.roomId === roomId
                && streamTarget.index === i
                && streamTarget.shapeKey === shapeKey
                && hashes.has(streamTarget.hash)){
                const inst = mountInstances.get(streamTarget.hash);
                const element = chatBody.querySelector(`[x-hashed="${streamTarget.hash}"]`);
                if(inst && element){
                    mountInstances.delete(streamTarget.hash);
                    hashes.delete(streamTarget.hash);
                    mountInstances.set(currentHash, inst);
                    element.setAttribute('x-hashed', currentHash.toString());
                    streamTarget.hash = currentHash;
                    inst.updateStreamingDisplay?.({
                        isOptimizedStreamingMessage: activeStreamingMessage,
                        streamingOptimizationMode: performanceMode,
                        rawStreamingText: message.data,
                        message: message.data,
                        isStreaming,
                    });
                    updatedInPlace = true;
                }
            }
            if(!updatedInPlace && !hashes.has(currentHash)){
                if(isGenerating && i === messages.length - 1){
                    streamTarget = { roomId, index: i, hash: currentHash, shapeKey };
                }
                const b = document.createElement('div');
                b.setAttribute('x-hashed', currentHash.toString());
                b.classList.add('chat-message-container');
                const inst = mount(Chat, {
                    target: b,
                    props: {
                        message: message.data,
                        isLastMemory: false,
                        idx: i,
                        totalLength: messages.length,
                        img: message.role === 'user' ? userImage : charImage,
                        onReroll: onReroll,
                        unReroll: unReroll,
                        rerollIcon: 'dynamic',
                        character: simpleChar,
                        largePortrait: messageLargePortrait,
                        messageGenerationInfo: message.generationInfo,
                        role: message.role,
                        isStreaming,
                        name: message.role === 'user' ? currentUsername : currentCharacter.name,
                        isComment: message.isComment ?? false,
                        disabled: message.disabled ?? false,
                        isOptimizedStreamingMessage: activeStreamingMessage,
                        streamingOptimizationMode: performanceMode,
                        rawStreamingText: message.data,
                    },

                })
                mountInstances.set(currentHash, inst);
                const nextElement = nextHash === 0 ? null : chatBody.querySelector(`[x-hashed="${nextHash}"]`);
                if(nextElement){
                    chatBody.insertBefore(b, nextElement?.nextSibling);
                }
                else{
                    chatBody.prepend(b);
                }
            }
            else if(!updatedInPlace){
                mountInstances.get(currentHash)?.updateStreamingDisplay?.({
                    isOptimizedStreamingMessage: activeStreamingMessage,
                    streamingOptimizationMode: performanceMode,
                    rawStreamingText: message.data,
                })
            }
            nextHash = currentHash;
            
        }

        //@ts-expect-error Set<T> requires type arg, and Set.difference needs 'esnext' lib (polyfilled by Core-js)
        const toRemove:Set = hashes.difference(currentHashes);
        toRemove.forEach((hash) => {
            const inst = mountInstances.get(hash);
            if(inst){
                unmount(inst);
                mountInstances.delete(hash);
            }
            const element = chatBody.querySelector(`[x-hashed="${hash}"]`);
            if(element){
                chatBody.removeChild(element);
            }
        });

        hashes = currentHashes;
        // Keep it until the whole generation is done (output triggers, inlays and output listeners can
        // still rewrite the message after streaming has ended), then forget it, so a later change
        // (an edit, a plugin) remounts the message.
        if(!chatIsStreaming && !get(doingChat)){
            streamTarget = null;
        }

    };

    // Often no update runs after the generation ends, so also forget the target here.
    const unsubscribeDoingChat = doingChat.subscribe((doing) => {
        if(!doing && !currentCharacter.chats?.[currentCharacter.chatPage]?.isStreaming){
            streamTarget = null;
        }
    });

    onDestroy(() => {
        unsubscribeDoingChat();
        console.log('Unmounting Chats');
        hashes.clear();
        mountInstances.forEach((inst) => {
            unmount(inst);
        });
        mountInstances.clear();
    })

    function checkIfAtBottom() {
        if (!chatBody || !chatBody.parentElement) return true;
        const sc = chatBody.parentElement;
        const lastEl = chatBody.firstElementChild;
        if (!lastEl) return true;
        const rect = lastEl.getBoundingClientRect();
        const scRect = sc.getBoundingClientRect();
        return rect.top <= scRect.bottom + 100;
    }

    export const scrollToLatestMessage = () => {
        if(!chatBody) return;
        hasNewUnreadMessage = false;
        const element = chatBody.firstElementChild;
        if(element){
             element.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
    }

    let previousLength = 0;
    let previousChatRoomId: string | null = null;

    $effect(() => {
        console.log('Updating Chats');
        void $ReloadChatPointer; // Make $effect track ReloadChatPointer changes
        const currentChatRoomId = getCurrentChatRoomId();
        const isSameChat = currentChatRoomId === previousChatRoomId;
        const messagesAdded = isSameChat && messages.length > previousLength;
        // Read layout only when it is needed: a message re-rendered in this same update may still be
        // empty (its {#await} renders a microtask later), and forcing a layout now collapses it,
        // which snaps the chat scroll to the bottom.
        const wasAtBottom = messagesAdded ? checkIfAtBottom() : true;
        updateChatBody()

        // Only auto-scroll if it's the same chat and new messages were added
        if(messagesAdded){
            const lastMsg = messages[messages.length - 1];
            if(lastMsg && lastMsg.role === 'char' && DBState.db.autoScrollToNewMessage){
                if(wasAtBottom || DBState.db.alwaysScrollToNewMessage){
                    const element = chatBody.firstElementChild;
                    if(element){
                        setTimeout(() => {
                            element.scrollIntoView({ behavior: 'instant', block: 'start' });
                        }, 700);
                    }
                } else {
                    hasNewUnreadMessage = true;
                }
            }
        }
        previousLength = messages.length;
        previousChatRoomId = currentChatRoomId;
    })

</script>

<div class="flex flex-col-reverse" bind:this={chatBody}></div>
