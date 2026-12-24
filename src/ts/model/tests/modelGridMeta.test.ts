import { describe, expect, test, vi } from 'vitest'
import { applyModelGridMeta, toModelGridStoredMeta } from '../modelGrid'
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer, type LLMModel } from '../types'

vi.mock('src/ts/storage/database.svelte', () => ({ getDatabase: () => ({}) }))
vi.mock('src/ts/globalApi.svelte', () => ({ globalFetch: vi.fn() }))

const { toModelGridItem: openRouterItem, toOpenRouterTokenizer } = await import('../openrouter')
const { toModelGridItem: nanoGPTItem } = await import('../nanogpt')
const { toModelGridItem: ollamaItem } = await import('../ollama')

const listModel = (flags: LLMFlags[]): LLMModel => ({
    id: 'openrouter',
    name: 'OpenRouter',
    provider: LLMProvider.AsIs,
    format: LLMFormat.OpenAICompatible,
    flags,
    parameters: [],
    tokenizer: LLMTokenizer.Unknown,
})

describe('applyModelGridMeta', () => {
    test('applies meta stored for the configured model', () => {
        const model = listModel([LLMFlags.hasFullSystemPrompt, LLMFlags.hasImageInput])
        applyModelGridMeta(model, 'a/text-only', { model: 'a/text-only', imageInput: false, tokenizer: LLMTokenizer.Mistral })
        expect(model.flags).toEqual([LLMFlags.hasFullSystemPrompt])
        expect(model.tokenizer).toBe(LLMTokenizer.Mistral)

        // Ollama Cloud's fixed entry has no image flag, so a vision model adds it
        const visionModel = listModel([LLMFlags.hasStreaming])
        applyModelGridMeta(visionModel, 'a/vision', { model: 'a/vision', imageInput: true })
        expect(visionModel.flags).toEqual([LLMFlags.hasStreaming, LLMFlags.hasImageInput])
    })

    test('ignores meta stored for another model and guesses the tokenizer', () => {
        const model = listModel([LLMFlags.hasImageInput])
        applyModelGridMeta(model, 'anthropic/claude-opus-4', { model: 'a/text-only', imageInput: false, tokenizer: LLMTokenizer.Mistral })
        expect(model.flags).toEqual([LLMFlags.hasImageInput])
        expect(model.tokenizer).toBe(LLMTokenizer.Claude)
    })

    test('keeps the entry as it is when nothing is known', () => {
        const model = listModel([LLMFlags.hasStreaming])
        applyModelGridMeta(model, 'qwen/qwen3-235b-a22b', { model: 'qwen/qwen3-235b-a22b' })
        expect(model.flags).toEqual([LLMFlags.hasStreaming])
        expect(model.tokenizer).toBe(LLMTokenizer.Unknown)
    })
})

describe('toModelGridStoredMeta', () => {
    test('stores meta with its model id', () => {
        expect(toModelGridStoredMeta('a/b', { imageInput: false })).toEqual({ model: 'a/b', imageInput: false })
    })

    test('stores nothing when the list has nothing to add', () => {
        expect(toModelGridStoredMeta('a/b', undefined)).toBeNull()
        expect(toModelGridStoredMeta('a/b', { imageInput: undefined, tokenizer: undefined })).toBeNull()
    })
})

describe('list meta', () => {
    test('OpenRouter reads input modalities and the tokenizer family', () => {
        const item = openRouterItem({
            id: 'mistralai/mistral-small', name: '', cleanName: '', provider: '', price: 0, priceDisplay: '',
            context_length: 0, description: '', promptPrice1M: undefined, completionPrice1M: undefined,
            cacheReadPrice1M: undefined, cacheWritePrice1M: undefined, internalReasoningPrice1M: undefined,
            inputModalities: ['text'], tokenizer: 'Mistral',
        })
        expect(item.meta).toEqual({ imageInput: false, tokenizer: LLMTokenizer.Mistral })
    })

    test('OpenRouter families that span tokenizers use the model id', () => {
        expect(toOpenRouterTokenizer('openai/gpt-4-turbo', 'GPT')).toBe(LLMTokenizer.tiktokenCl100kBase)
        expect(toOpenRouterTokenizer('openai/codex-mini', 'GPT')).toBe(LLMTokenizer.tiktokenO200Base)
        expect(toOpenRouterTokenizer('deepseek/deepseek-v4-pro', 'DeepSeek')).toBe(LLMTokenizer.DeepSeekV4)
        expect(toOpenRouterTokenizer('z-ai/glm-5', 'Other')).toBe(LLMTokenizer.GLM5)
        expect(toOpenRouterTokenizer('qwen/qwen3-235b-a22b', 'Qwen3')).toBeUndefined()
        // The family is trusted over other names in the id
        expect(toOpenRouterTokenizer('deepseek/deepseek-r1-distill-llama-70b', 'DeepSeek')).toBe(LLMTokenizer.DeepSeek)
        expect(toOpenRouterTokenizer('openai/gpt-4o-mini-claude-style', 'GPT')).toBe(LLMTokenizer.tiktokenO200Base)
    })

    test('NanoGPT reads the vision capability', () => {
        const item = nanoGPTItem({
            id: 'anthropic/claude-sonnet-4.5', name: '', owned_by: '', context_length: 0, max_output_tokens: 0,
            description: '', capabilities: { vision: true }, promptPrice1M: undefined, completionPrice1M: undefined,
        })
        expect(item.meta).toEqual({ imageInput: true, tokenizer: LLMTokenizer.Claude })
    })

    test('Ollama reads capabilities, which only Ollama Cloud reports', () => {
        expect(ollamaItem({ model: 'glm-5', capabilities: ['completion', 'thinking'] }, 'cloud').meta)
            .toEqual({ imageInput: false, tokenizer: LLMTokenizer.GLM5 })
        expect(ollamaItem({ model: 'llava:7b' }, 'local').meta).toEqual({ imageInput: undefined, tokenizer: undefined })
        expect(ollamaItem({ model: 'llava:7b', capabilities: 'vision' as any }, 'cloud').meta.imageInput).toBeUndefined()
    })
})
