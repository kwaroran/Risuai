import type { ModelGridItem, ModelGridSource } from "./modelGrid"
import { parseOpenRouterModels, toModelGridItem } from "./openrouter"

export async function getTrustedRouterModels(): Promise<ModelGridItem[]> {
    try {
        // Public endpoint, so the list loads before a key is entered
        const list = await fetch("https://api.trustedrouter.com/v1/models").then((res) => res.json())
        const textModels = list.data.filter((model: any) => model.architecture?.output_modalities?.includes('text'))
        return parseOpenRouterModels(textModels).map(toModelGridItem)
    } catch (error) {
        return []
    }
}

export const trustedRouterModelSource: ModelGridSource = {
    label: 'TrustedRouter',
    cacheKey: () => '',
    fetchItems: getTrustedRouterModels,
    modelKey: 'trustedrouterRequestModel',
    nameKey: 'trustedrouterRequestModelName',
    inputModeKey: 'trustedrouterInputMode',
    pinnedItems: [
        { id: 'trustedrouter/auto', displayName: 'TrustedRouter Auto', providerName: 'TrustedRouter' },
    ],
}
