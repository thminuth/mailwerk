import { chat } from "./ollama-manager/model-manager";

const LANGUAGE_NAMES: Record<string, string> = {
  de: "Deutsch",
  en: "English",
  fr: "Français",
  es: "Español",
  it: "Italiano",
  pt: "Português",
  nl: "Nederlands",
  pl: "Polski",
  ru: "Русский",
  uk: "Українська",
  zh: "中文",
  ja: "日本語",
  ar: "العربية",
  tr: "Türkçe",
};

export interface TranslationResult {
  language: string;
  code: string;
  text: string;
}

export class TranslationService {
  async translate(text: string, targetLanguages: string[]): Promise<TranslationResult[]> {
    const cleaned = text.trim();
    if (!cleaned) {
      throw new Error("Text is required");
    }
    const unique = Array.from(new Set(targetLanguages.map((l) => l.trim().toLowerCase()).filter(Boolean)));
    if (unique.length === 0) {
      throw new Error("At least one target language is required");
    }

    const settled = await Promise.allSettled(
      unique.map(async (code) => {
        const language = LANGUAGE_NAMES[code] || code;
        const messages = [
          {
            role: "system",
            content: `You are a professional translator. Translate the user's text into ${language}. Preserve line breaks and paragraph structure. Return only the translated text, without explanations, notes, or markdown.`,
          },
          { role: "user", content: cleaned },
        ];
        const translated = await chat("translation", messages, { temperature: 0.2 });
        return { language, code, text: (translated || "").trim() };
      }),
    );

    return settled.map((result, index) => {
      const code = unique[index] as string;
      const language = LANGUAGE_NAMES[code] || code;
      if (result.status === "fulfilled") {
        return result.value;
      }
      console.error(`[Translation] Failed for ${code}:`, result.reason);
      return { language, code, text: "" };
    });
  }
}
