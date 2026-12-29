import { describe, expect, test } from 'vitest'
import { toOllamaMessages } from '../ollama'

describe('toOllamaMessages', () => {
    test('moves image inlays into images as bare base64', () => {
        expect(toOllamaMessages([
            { role: 'system', content: 'Be brief.' },
            {
                role: 'user',
                content: 'What is this?',
                multimodals: [
                    { type: 'image', base64: 'data:image/png;base64,aGVsbG8=' },
                    { type: 'audio', base64: 'data:audio/mp3;base64,c291bmQ=' },
                ],
            },
            { role: 'assistant', content: 'A cat.', multimodals: [] },
        ])).toEqual([
            { role: 'system', content: 'Be brief.' },
            { role: 'user', content: 'What is this?', images: ['aGVsbG8='] },
            { role: 'assistant', content: 'A cat.' },
        ])
    })

    test('drops roles the chat API does not take', () => {
        expect(toOllamaMessages([{ role: 'function', content: '{}' }])).toEqual([])
    })
})
