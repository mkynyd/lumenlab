import { getProviderApiKey } from "@/lib/data/provider-access";
import {
  DEFAULT_CHAT_MODEL,
  providerForChatModel,
} from "@/lib/chat/model-catalog";
import type { ResponsesProvider } from "@/lib/models/endpoints";

export interface TextCompletionAccess {
  apiKey: string;
  provider: ResponsesProvider;
  model: string;
}

/**
 * Resolves the key/model/provider tuple for one-shot text work (titles,
 * compression, enhancement, classification). Use the same provider routing as chat.
 */
export async function getTextCompletionAccess(
  userId: string,
  model: string = DEFAULT_CHAT_MODEL
): Promise<TextCompletionAccess> {
  const provider = providerForChatModel(model);
  if (!provider) {
    throw new Error(`模型 ${model} 没有可用的供应商路由`);
  }
  const apiKey = await getProviderApiKey(userId, provider);
  return { apiKey, provider, model };
}
