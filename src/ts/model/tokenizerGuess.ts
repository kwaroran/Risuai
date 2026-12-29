import { LLMTokenizer } from './types'

// Version numbers end at a non-digit, so "llama-34b" is not Llama 3
const o200kGptIds = /gpt-([5-9]|4o|4\.[1-9]|oss)|chatgpt|(^|\/)o[1-9]($|[-:])/
const cl100kGptIds = /gpt-(3\.5|4)(?!\d)/
const deepSeekV4Ids = /deepseek[-_.]?v4(?!\d)/

/** For a model already known to be GPT: the older GPT-3.5 and GPT-4 models use cl100k, the rest o200k */
export function guessGptTokenizer(modelId: string): LLMTokenizer {
    const id = modelId.toLowerCase()
    return !o200kGptIds.test(id) && cl100kGptIds.test(id) ? LLMTokenizer.tiktokenCl100kBase : LLMTokenizer.tiktokenO200Base
}

/** For a model already known to be DeepSeek */
export function guessDeepSeekTokenizer(modelId: string): LLMTokenizer {
    return deepSeekV4Ids.test(modelId.toLowerCase()) ? LLMTokenizer.DeepSeekV4 : LLMTokenizer.DeepSeek
}

/**
 * Guesses a model's tokenizer from its id, for model lists that do not report one.
 * Returns undefined when none of the bundled tokenizers fits, so callers keep their default.
 */
export function guessTokenizerFromModelId(modelId: string): LLMTokenizer | undefined {
    if (!modelId) return undefined
    const id = modelId.toLowerCase()

    // Distilled models use their base model's tokenizer, which the id does not name reliably
    if (id.includes('distill')) return undefined

    if (id.includes('claude')) return LLMTokenizer.Claude
    if (id.includes('deepseek')) return guessDeepSeekTokenizer(id)
    if (/glm[-_.]?5(?!\d)/.test(id)) return LLMTokenizer.GLM5
    // The GLM4 tokenizer matches GLM-4.5 and later, not the older GLM-4 releases
    if (/glm[-_.]?4\.[5-9](?!\d)/.test(id)) return LLMTokenizer.GLM4
    // Gemini is counted with the Gemma tokenizer, as the Google models do without API counting
    if (id.includes('gemma') || id.includes('gemini')) return LLMTokenizer.Gemma
    if (/mistral|mixtral|ministral|codestral|magistral|devstral|pixtral/.test(id)) return LLMTokenizer.Mistral
    if (/llama[-_.]?3(?!\d)/.test(id)) return LLMTokenizer.Llama3
    if (/llama[-_.]?2(?!\d)/.test(id)) return LLMTokenizer.Llama
    if (/command-(r|a)|cohere/.test(id)) return LLMTokenizer.Cohere
    if (o200kGptIds.test(id)) return LLMTokenizer.tiktokenO200Base
    if (cl100kGptIds.test(id)) return LLMTokenizer.tiktokenCl100kBase
    return undefined
}
