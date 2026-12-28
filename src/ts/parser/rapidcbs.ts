import {
    dropPanpkaRcbs,
    initPanpkaRcbs,
    rcbsChatParser,
    type RCBSArgs,
    type RCBSHost,
} from "@panpka/rapidcbs";
import rcbsWasmUrl from "@panpka/rapidcbs/rcbs.wasm?url";
import { get } from "svelte/store";
import { getModelInfo, type LLMModel } from "../model/modellist";
import { LLMFlags, LLMFormat } from "../model/types";
import { isNodeServer, isTauri } from "../platform";
import { getModuleLorebooks, getModules, type RisuModule } from "../process/modules";
import { appVer, type Chat, type character, type Database, type groupChat } from "../storage/database.svelte";
import { CurrentTriggerIdStore, DBState, selectedCharID } from "../stores.svelte";
import { getPersonaPrompt, getUserName } from "../util";
import { getChatVar, getGlobalChatVar, setChatVar } from "./chatVar.svelte";
import type { CbsConditions } from "./parser.svelte";

export interface RapidCBSArgs extends RCBSArgs {
    chatID: number;
    db: Database;
    chara: character | string | null;
    consistantChar: boolean;
    role?: string;
    cbsConditions: CbsConditions;
    _selchar?: character | groupChat | null;
    _targetChar?: character | groupChat | null;
    _chat?: Chat | null;
    _modelInfo?: LLMModel | null;
    _modules?: RisuModule[] | null;
    _displays?: string[] | null;
    _moduleLorebooks?: string[] | null;
}

function getSelChar(args: RapidCBSArgs): character | groupChat | undefined {
    if (args._selchar !== undefined) {
        return args._selchar ?? undefined;
    }
    const sel = args.db?.characters?.[get(selectedCharID)];
    args._selchar = sel ?? null;
    return sel;
}

function getTargetChar(args: RapidCBSArgs): character | groupChat | undefined {
    if (args._targetChar !== undefined) {
        return args._targetChar ?? undefined;
    }
    const argChara = args.chara;
    const target = (argChara && typeof argChara !== "string") ? argChara : getSelChar(args);
    args._targetChar = target ?? null;
    return target;
}

function getChat(args: RapidCBSArgs): Chat | undefined {
    if (args._chat !== undefined) {
        return args._chat ?? undefined;
    }
    const selchar = getSelChar(args);
    const chat = selchar?.chats?.[selchar.chatPage];
    args._chat = chat ?? null;
    return chat;
}

function getCachedModelInfo(args: RapidCBSArgs): LLMModel | undefined {
    if (args._modelInfo !== undefined) {
        return args._modelInfo ?? undefined;
    }
    const aiModel = args.db?.aiModel;
    const info = aiModel !== undefined ? getModelInfo(aiModel) : undefined;
    args._modelInfo = info ?? null;
    return info;
}

function getCachedModules(args: RapidCBSArgs): RisuModule[] {
    if (args._modules !== undefined && args._modules !== null) {
        return args._modules;
    }
    const mods = getModules() ?? [];
    args._modules = mods;
    return mods;
}

function getCachedDisplays(args: RapidCBSArgs): string[] | undefined {
    if (args._displays !== undefined) {
        return args._displays ?? undefined;
    }
    const selchar = getSelChar(args);
    if (!selchar) {
        args._displays = null;
        return undefined;
    }
    if (selchar.type === "group" || !selchar.prebuiltAssetCommand) {
        args._displays = [];
        return args._displays;
    }
    const excludes = selchar.prebuiltAssetExclude ?? [];
    const arr = (selchar.additionalAssets ?? [])
        .filter((f) => !excludes.includes(f[1]))
        .map((f) => f[0]);
    args._displays = arr;
    return arr;
}

function getCachedModuleLorebooks(args: RapidCBSArgs): string[] {
    if (args._moduleLorebooks !== undefined && args._moduleLorebooks !== null) {
        return args._moduleLorebooks;
    }
    const lorebooks = (getModuleLorebooks() ?? []).map((v) => JSON.stringify(v));
    args._moduleLorebooks = lorebooks;
    return lorebooks;
}

function getGreeting(args: RapidCBSArgs): string | undefined {
    const selchar = getSelChar(args);
    const chat = getChat(args);
    if (!selchar || !chat) {
        return undefined;
    }
    return chat.fmIndex === -1
        ? selchar.firstMessage
        : selchar.alternateGreetings?.[chat.fmIndex];
}

const rapidCBSHost: RCBSHost<RapidCBSArgs> = {
    getText(key, args) {
        switch (key) {
            case "userName":
                return args.consistantChar ? "username" : getUserName();
            case "persona":
                return getPersonaPrompt();
            case "charName": {
                if (args.consistantChar) {
                    return "botname";
                }
                const currentChar = getSelChar(args);
                if (currentChar && currentChar.type !== "group") {
                    return currentChar.nickname || currentChar.name;
                }
                if (args.chara) {
                    return typeof args.chara === "string" ? args.chara : args.chara.name;
                }
                return currentChar ? currentChar.name : undefined;
            }
            case "charId":
                return getSelChar(args)?.chaId;
            case "personality": {
                const c = getTargetChar(args);
                return !c || c.type === "group" ? undefined : c.personality;
            }
            case "description": {
                const c = getTargetChar(args);
                return !c || c.type === "group" ? undefined : c.desc;
            }
            case "scenario": {
                const c = getTargetChar(args);
                return !c || c.type === "group" ? undefined : c.scenario;
            }
            case "exampleMsg": {
                const c = getTargetChar(args);
                return !c || c.type === "group" ? undefined : c.exampleMessage;
            }
            case "chatId":
                return getChat(args)?.id;
            case "authorNote": {
                const chat = getChat(args);
                if (chat?.note) {
                    return chat.note;
                }
                const template = args.db?.promptTemplate;
                if (template) {
                    for (const v of template) {
                        if (v.type === "authornote" && v.defaultText) {
                            return v.defaultText;
                        }
                    }
                }
                return "";
            }
            case "currentRole":
                return args.cbsConditions.chatRole || undefined;
            case "defaultRole":
                return args.role;
            case "greeting":
                return getGreeting(args);
            case "greetingIndex": {
                const chat = getChat(args);
                return chat?.fmIndex !== undefined ? String(chat.fmIndex) : undefined;
            }
            case "mainPrompt":
                return args.db?.mainPrompt;
            case "jailbreak":
                return args.db?.jailbreak;
            case "globalNote":
                return args.db?.globalNote;
            case "triggerId":
                return get(CurrentTriggerIdStore) ?? undefined;
            case "version":
                return appVer;
            case "platform":
                return isTauri ? "local" : isNodeServer ? "node" : "web";
            case "hostLanguage":
                return args.db?.language;
            case "browserLanguage":
                return typeof navigator !== "undefined" ? navigator.language : undefined;
            case "screenWidth":
                return typeof window !== "undefined" ? String(window.innerWidth) : undefined;
            case "screenHeight":
                return typeof window !== "undefined" ? String(window.innerHeight) : undefined;
            case "maxContext":
                return args.db?.maxContext !== undefined ? String(args.db.maxContext) : undefined;
            case "modelFullName": {
                const m = getCachedModelInfo(args);
                return m ? (m.name ?? m.id) : undefined;
            }
            case "modelShortName": {
                const m = getCachedModelInfo(args);
                return m ? (m.shortName ?? m.name ?? m.id) : undefined;
            }
            case "modelInternalId": {
                const m = getCachedModelInfo(args);
                return m ? (m.internalID ?? m.id) : undefined;
            }
            case "mainModel":
                return args.db?.aiModel;
            case "auxModel":
                return args.db?.subModel;
            case "modelFormat": {
                const m = getCachedModelInfo(args);
                return m?.format !== undefined ? String(m.format) : undefined;
            }
            case "modelProvider": {
                const m = getCachedModelInfo(args);
                return m?.provider !== undefined ? String(m.provider) : undefined;
            }
            case "modelTokenizer": {
                const m = getCachedModelInfo(args);
                return m?.tokenizer !== undefined ? String(m.tokenizer) : undefined;
            }
            default:
                return undefined;
        }
    },

    getBool(key, args) {
        switch (key) {
            case "isGroup": {
                const selchar = getSelChar(args);
                return !selchar || selchar.type === "group";
            }
            case "isGreeting":
                return !!args.cbsConditions.firstmsg;
            case "jailbreakOn":
                return !!args.db?.jailbreakToggle;
            case "canPrefill": {
                const aiModel = args.db?.aiModel;
                if (!aiModel) {
                    return false;
                }
                const modelInfo = getCachedModelInfo(args);
                if (
                    modelInfo &&
                    (modelInfo.format === LLMFormat.Anthropic ||
                        modelInfo.format === LLMFormat.AnthropicLegacy)
                ) {
                    return modelInfo.flags.includes(LLMFlags.hasPrefill);
                }
                return aiModel.startsWith("claude");
            }
            case "isCharGroup":
                return getTargetChar(args)?.type === "group";
            default:
                return false;
        }
    },

    getListLen(key, args) {
        switch (key) {
            case "messages":
            case "messageTexts":
            case "messageRoles":
                return getChat(args)?.message?.length;
            case "emotions":
                return getSelChar(args)?.emotionImages?.length;
            case "displays":
                return getCachedDisplays(args)?.length;
            case "assets": {
                const selchar = getSelChar(args);
                return selchar && selchar.type !== "group"
                    ? selchar.additionalAssets?.length
                    : undefined;
            }
            case "charLorebooks": {
                const achara = getTargetChar(args);
                if (!achara) return undefined;
                return achara.type === "group" ? 0 : (achara.globalLore?.length ?? 0);
            }
            case "chatLorebooks": {
                const chat = getChat(args);
                if (!chat) return undefined;
                return chat.localLore?.length ?? 0;
            }
            case "moduleLorebooks":
                return getCachedModuleLorebooks(args).length;
            default:
                return undefined;
        }
    },

    getListItem(key, at, args) {
        switch (key) {
            case "messages": {
                const msg = getChat(args)?.message?.[at];
                return msg !== undefined ? JSON.stringify(msg) : undefined;
            }
            case "messageTexts":
                return getChat(args)?.message?.[at]?.data;
            case "messageRoles":
                return getChat(args)?.message?.[at]?.role;
            case "emotions":
                return getSelChar(args)?.emotionImages?.[at]?.[0];
            case "displays":
                return getCachedDisplays(args)?.[at];
            case "assets": {
                const selchar = getSelChar(args);
                return selchar && selchar.type !== "group"
                    ? selchar.additionalAssets?.[at]?.[0]
                    : undefined;
            }
            case "charLorebooks": {
                const achara = getTargetChar(args);
                if (!achara || achara.type === "group") return undefined;
                const lore = achara.globalLore?.[at];
                return lore !== undefined ? JSON.stringify(lore) : undefined;
            }
            case "chatLorebooks": {
                const lore = getChat(args)?.localLore?.[at];
                return lore !== undefined ? JSON.stringify(lore) : undefined;
            }
            case "moduleLorebooks":
                return getCachedModuleLorebooks(args)[at];
            default:
                return undefined;
        }
    },

    setChatVar(key, value) {
        const sel = DBState.db?.characters?.[get(selectedCharID)];
        if (!sel?.chats?.[sel.chatPage]) {
            return;
        }
        setChatVar(key, value as string);
    },

    getChatVar(key) {
        const val = getChatVar(key);
        return val === undefined || val === null ? undefined : String(val);
    },

    getGlobalVar(key) {
        const val = getGlobalChatVar(key);
        return val === undefined || val === null ? undefined : String(val);
    },

    getCurrIndex(args) {
        return args.chatID >= 0 ? args.chatID : undefined;
    },

    getLastMsg(role, end, args) {
        const msgs = getChat(args)?.message;
        if (!msgs) {
            return undefined;
        }
        for (let i = Math.min(end, msgs.length) - 1; i >= 0; i--) {
            if (msgs[i]?.role === role) {
                return i;
            }
        }
        return undefined;
    },

    getMsgTime(at, args) {
        const msgs = getChat(args)?.message;
        if (!msgs || at < 0 || at >= msgs.length) {
            return undefined;
        }
        const t = msgs[at]?.time;
        return typeof t === "number" ? t : null;
    },

    isModuleEnabled(name, args) {
        return getCachedModules(args).some((m) => m.namespace === name);
    },

    getModuleAssetLen(name, args) {
        const mod = getCachedModules(args).find((m) => m.namespace === name);
        return mod?.assets?.length;
    },

    getModuleAsset(name, at, args) {
        const mod = getCachedModules(args).find((m) => m.namespace === name);
        return mod?.assets?.[at]?.[0];
    },
};

let rapidCBSReady = false;
let rapidCBSInitPromise: Promise<boolean> | null = null;

export function isRapidCBSReady(): boolean {
    return rapidCBSReady;
}

export function initRapidCBS(
    source: string | URL | BufferSource | WebAssembly.Module = rcbsWasmUrl,
): Promise<boolean> {
    if (rapidCBSReady) {
        return Promise.resolve(true);
    }
    rapidCBSInitPromise ??= initPanpkaRcbs(source, rapidCBSHost)
        .then(() => {
            rapidCBSReady = true;
            return true;
        })
        .catch((err) => {
            console.error(
                "Failed to initialize RapidCBS WASM, falling back to legacy JS CBS parser:",
                err,
            );
            rapidCBSInitPromise = null;
            return false;
        });
    return rapidCBSInitPromise;
}

export function resetRapidCBSForTesting(): boolean {
    if (!dropPanpkaRcbs()) {
        return false;
    }
    rapidCBSReady = false;
    rapidCBSInitPromise = null;
    return true;
}

export function renderRapidCBS(text: string, args: RapidCBSArgs): string {
    return rcbsChatParser(text, args);
}
