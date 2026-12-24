import { describe, expect, test } from 'vitest'
import { guessDeepSeekTokenizer, guessGptTokenizer, guessTokenizerFromModelId } from '../tokenizerGuess'
import { LLMTokenizer } from '../types'

describe('guessTokenizerFromModelId', () => {
    test.each([
        ['anthropic/claude-sonnet-4.5', LLMTokenizer.Claude],
        ['openai/gpt-4o-mini', LLMTokenizer.tiktokenO200Base],
        ['openai/gpt-5.1', LLMTokenizer.tiktokenO200Base],
        ['openai/o3-mini', LLMTokenizer.tiktokenO200Base],
        ['gpt-oss:120b', LLMTokenizer.tiktokenO200Base],
        ['openai/gpt-4-turbo', LLMTokenizer.tiktokenCl100kBase],
        ['openai/gpt-3.5-turbo', LLMTokenizer.tiktokenCl100kBase],
        ['deepseek/deepseek-chat-v3.1', LLMTokenizer.DeepSeek],
        ['deepseek-v4.1-flash:1214', LLMTokenizer.DeepSeekV4],
        ['z-ai/glm-5', LLMTokenizer.GLM5],
        ['z-ai/GLM-4.6', LLMTokenizer.GLM4],
        ['google/gemma-3-27b-it', LLMTokenizer.Gemma],
        ['google/gemini-2.5-pro', LLMTokenizer.Gemma],
        ['mistralai/ministral-8b', LLMTokenizer.Mistral],
        ['meta-llama/llama-3.3-70b-instruct', LLMTokenizer.Llama3],
        ['meta-llama/llama-2-13b-chat', LLMTokenizer.Llama],
        ['cohere/command-r-plus', LLMTokenizer.Cohere],
    ])('%s', (id, tokenizer) => {
        expect(guessTokenizerFromModelId(id)).toBe(tokenizer)
    })

    test('leaves models without a bundled tokenizer alone', () => {
        for (const id of [
            '',
            'openrouter/auto',
            'qwen/qwen3-235b-a22b',
            'moonshotai/kimi-k2',
            'z-ai/glm-4-32b',
            // Distilled models use their base model's tokenizer
            'deepseek/deepseek-r1-distill-llama-70b',
            // A parameter count is not a version number
            'codellama/codellama-34b-instruct',
            'huggyllama/llama-30b',
        ]) {
            expect(guessTokenizerFromModelId(id)).toBeUndefined()
        }
    })
})

describe('guesses within a known family', () => {
    test('GPT models use o200k unless the id names GPT-3.5 or GPT-4', () => {
        expect(guessGptTokenizer('openai/gpt-4-turbo')).toBe(LLMTokenizer.tiktokenCl100kBase)
        expect(guessGptTokenizer('openai/gpt-3.5-turbo')).toBe(LLMTokenizer.tiktokenCl100kBase)
        expect(guessGptTokenizer('openai/gpt-4o')).toBe(LLMTokenizer.tiktokenO200Base)
        expect(guessGptTokenizer('openai/gpt-4.1-mini')).toBe(LLMTokenizer.tiktokenO200Base)
        expect(guessGptTokenizer('openai/gpt-audio')).toBe(LLMTokenizer.tiktokenO200Base)
    })

    test('DeepSeek models pick V4 or the older tokenizer', () => {
        expect(guessDeepSeekTokenizer('deepseek/deepseek-v4.1-flash')).toBe(LLMTokenizer.DeepSeekV4)
        expect(guessDeepSeekTokenizer('deepseek/deepseek-chat-v3.1')).toBe(LLMTokenizer.DeepSeek)
        expect(guessDeepSeekTokenizer('deepseek/deepseek-r1-distill-llama-70b')).toBe(LLMTokenizer.DeepSeek)
    })
})
