import { getDatabase } from "src/ts/storage/database.svelte";
import { BF16_DEFAULT_MODEL } from "src/ts/model/bf16";

export function getGenerationModelString(name?:string){
    const db = getDatabase()
    switch (name ?? db.aiModel){
        case 'reverse_proxy':
            return 'custom-' + (db.reverseProxyOobaMode ? 'ooba' : db.customProxyRequestModel)
        case 'openrouter':
            return 'openrouter-' + db.openrouterRequestModel
        case 'bf16': {
            const modelLabel = db.bf16RequestModelName || db.bf16RequestModel || BF16_DEFAULT_MODEL
            return 'bf16.ai ' + modelLabel
        }
        case 'nanogpt': {
            const modelLabel = db.nanogptRequestModelName || db.nanogptRequestModel
            return 'NanoGPT ' + modelLabel + (db.nanogptUseSubscriptionEndpoint ? ' [SUB]' : '')
        }
        case 'ollama-hosted':
        case 'ollama-cloud': {
            const modelLabel = name === 'ollama-cloud'
                ? db.ollamaCloudModelName || db.ollamaCloudModel
                : db.ollamaModelName || db.ollamaModel
            return `Ollama ${name === 'ollama-cloud' ? 'Cloud' : 'Local'} ${modelLabel}`
        }
        default:
            return name ?? db.aiModel
    }
}
