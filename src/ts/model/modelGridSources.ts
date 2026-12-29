import type { ModelGridSource, ModelGridSourceId } from "./modelGrid"
import { nanoGPTModelSource } from "./nanogpt"
import { ollamaCloudModelSource } from "./ollama"
import { openRouterModelSource } from "./openrouter"

export type { ModelGridSourceId } from "./modelGrid"

/** Providers whose request model is picked with ModelGridPicker, keyed by aiModel id */
export const modelGridSources: Record<ModelGridSourceId, ModelGridSource> = {
    openrouter: openRouterModelSource,
    nanogpt: nanoGPTModelSource,
    'ollama-cloud': ollamaCloudModelSource,
}
