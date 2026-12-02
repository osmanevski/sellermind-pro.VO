/* SellerMind Pro — Yapay zeka sağlayıcı / model kataloğu.
 * Tek kaynak: hem service worker (importScripts) hem content script yükler.
 * Yeni model eklemek için sadece bu dosyayı düzenlemek yeterlidir.
 */
const AI_PROVIDERS = {
  openrouter: {
    label: "OpenRouter",
    keyField: "apiKey",
    modelField: "model",
    models: [
      { value: "google/gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite · Ekonomik" },
      { value: "openai/gpt-5.4-mini", label: "GPT-5.4 Mini · Dengeli" },
      { value: "deepseek/deepseek-chat", label: "DeepSeek V3 · Ekonomik" },
      { value: "anthropic/claude-haiku-4.5", label: "Claude Haiku 4.5 · Premium" }
    ]
  },
  anthropic: {
    label: "Claude",
    keyField: "anthropicApiKey",
    modelField: "anthropicModel",
    models: [
      { value: "claude-haiku-4-5", label: "Claude Haiku 4.5 · Ekonomik" },
      { value: "claude-sonnet-5", label: "Claude Sonnet 5 · Dengeli" },
      { value: "claude-opus-4-8", label: "Claude Opus 4.8 · Premium" }
    ]
  },
  gemini: {
    label: "Gemini",
    keyField: "geminiApiKey",
    modelField: "geminiModel",
    models: [
      { value: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite · Ekonomik" },
      { value: "gemini-3-flash", label: "Gemini 3 Flash · Dengeli" },
      { value: "gemini-3-pro", label: "Gemini 3 Pro · Premium" }
    ]
  },
  openai: {
    label: "GPT",
    keyField: "openaiApiKey",
    modelField: "openaiModel",
    models: [
      { value: "gpt-5.4-mini", label: "GPT-5.4 Mini · Ekonomik" },
      { value: "gpt-5.4", label: "GPT-5.4 · Premium" }
    ]
  },
  deepseek: {
    label: "DeepSeek",
    keyField: "deepseekApiKey",
    modelField: "deepseekModel",
    models: [
      { value: "deepseek-chat", label: "DeepSeek V3 · Ekonomik" },
      { value: "deepseek-reasoner", label: "DeepSeek R1 · Akıl yürütme" }
    ]
  }
};

const DEFAULT_PROVIDER = "openrouter";

/* Bilinmeyen / eski bir sağlayıcı adını güvenli varsayılana düşürür. */
function resolveProvider(name) {
  return AI_PROVIDERS[name] ? name : DEFAULT_PROVIDER;
}

/* İstenen model o sağlayıcıya ait değilse listenin ilk modelini döndürür. */
function resolveModel(provider, requested) {
  const models = AI_PROVIDERS[resolveProvider(provider)].models;
  return models.some(m => m.value === requested) ? requested : models[0].value;
}
