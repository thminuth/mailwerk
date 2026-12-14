export const getTranslationPrompt = (targetLang: string, segment: string) =>
  `Translate the following text to ${targetLang}. Output ONLY the translation, nothing else.\n\n${segment}`;

/**
 * Batch prompt: sends segments as a JSON array, expects a JSON array back.
 */
export const getBatchTranslationPrompt = (targetLang: string, segments: string[]) => {
  return `Translate the following JSON array of strings to ${targetLang}. 
Output ONLY a valid JSON array of strings containing the translations in the exact same order.
Do not add markdown formatting, explanations, or any other text.
Input array:
${JSON.stringify(segments)}
`;
};

