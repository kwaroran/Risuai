import type { OpenAIChat } from '../index.svelte'

export interface OllamaChatMessage {
    role: 'system' | 'user' | 'assistant'
    content: string
    images?: string[]
}

/** Builds messages for Ollama's native chat API, which takes images as bare base64 strings */
export function toOllamaMessages(formated: OpenAIChat[]): OllamaChatMessage[] {
    const messages: OllamaChatMessage[] = []
    for (const v of formated) {
        if (v.role !== 'assistant' && v.role !== 'user' && v.role !== 'system') continue
        const message: OllamaChatMessage = { role: v.role, content: v.content }
        const images = (v.multimodals ?? [])
            .filter((modal) => modal.type === 'image')
            // Inlays are data URLs; drop the "data:image/...;base64," prefix
            .map((modal) => modal.base64.slice(modal.base64.indexOf(',') + 1))
        if (images.length > 0) message.images = images
        messages.push(message)
    }
    return messages
}
