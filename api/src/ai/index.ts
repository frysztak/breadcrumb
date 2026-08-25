export { callStructured, type CallStructuredOptions } from "./structured.js";
export { embed, type EmbedOptions } from "./embeddings.js";
export {
  transcribeAudio,
  OpenAITranscriptionProvider,
  type TranscriptionProvider,
  type TranscribeAudioOptions,
} from "./transcription.js";
export { modelFor, getProvider, type AiTask } from "./client.js";
export type { AiProvider } from "./provider.js";
export { assertBudget, type BudgetLimits } from "./budget.js";
export * from "./prompts/index.js";
export { extractionSystemPrompt } from "./prompts/extraction.js";
export { structureSystemPrompt } from "./prompts/structure.js";
export { visionSystemPrompt } from "./prompts/vision.js";
export { cheapSystemPrompt } from "./prompts/cheap.js";
export {
  translateSystemPrompt,
  translateUserText,
} from "./prompts/translate.js";
