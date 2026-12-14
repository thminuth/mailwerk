export const LANGUAGE_DETECTION_SYSTEM_PROMPT = `You are a strict language detection engine.
Identify the dominant language of the user's email text snippet.
Ignore URLs, email addresses, brand names, proper names, postal addresses, and order numbers.
Base your decision strictly on the actual sentences, headings, and phrases in the text.
Reply ONLY with a valid JSON object, no markdown:
{"code":"<lowercase ISO 639-1 code, e.g. de, en, it, fr, es>","name":"<English language name>"}`;

/**
 * Analysis-only prompt. Translation is intentionally NOT part of this call:
 * the combined analysis+translation response for HTML-heavy mails exceeded the
 * model's output limits (truncated JSON) or made small models echo the source
 * segments instead of translating them. Translation now runs as separate,
 * chunked calls through the dedicated "translation" model role.
 */
export const DOCUMENT_ANALYSIS_SYSTEM_PROMPT = `You are a document analysis engine. Analyze the email/document and return a single valid JSON object.

TASK — LANGUAGE & METADATA:
- Detect original language (lowercase ISO 639-1 code, e.g. "de", "en", "it", "fr", "es", "nl", "pl"). If [DETECTED LANGUAGE] is provided, you MUST use that exact language code and name.
- Categorize into Group A (pick ONE: Privat | Geschäftlich) and Group B (pick ONE: Rechnung | Information | Vertrag | Werbung | Sonstiges).
- Determine priority (Hoch | Normal | Niedrig) and whether action is required (true | false).
- Provide a summary in exactly 2 German sentences based on [PLAIN TEXT BODY] and [TEXT SEGMENTS (CONTEXT)].

[TEXT SEGMENTS (CONTEXT)] is read-only context extracted from the email's HTML. NEVER translate it, echo it, or include it in your output. Translation is handled by a separate system.

OUTPUT FORMAT — valid JSON only, no markdown:
{
  "sprache": { "code": "<iso-code>", "name": "<Language Name>" },
  "kategorien": ["<Group A>", "<Group B>"],
  "priorität": "<Hoch|Normal|Niedrig>",
  "aktion": { "erforderlich": <true|false>, "beschreibung": "<Text in German, or null>" },
  "zusammenfassung": "<Genau 2 Sätze auf Deutsch>"
}

RULES:
- "sprache.code" MUST be lowercase ISO 639-1
- "kategorien" MUST contain EXACTLY 2 items (Group A, Group B)
- All analysis text fields (beschreibung, zusammenfassung) MUST be in German
- Output ONLY the JSON object above — no "uebersetzung" key, no translations, no segment lists.`;

export const getDocumentAnalysisUserPrompt = (
  plainText: string,
  textSegments: string[],
  detectedLanguage?: { code: string; name?: string } | null
) => {
  const langHeader = detectedLanguage?.code
    ? `[DETECTED LANGUAGE (authoritative)]:
code: ${detectedLanguage.code}${detectedLanguage.name ? ` (${detectedLanguage.name})` : ""}
${detectedLanguage.code === "de"
  ? 'Original is German.'
  : 'Original is NOT German. Keep this exact language in "sprache". Do NOT translate anything.'}

`
    : "";

  return `${langHeader}EMAIL CONTENT:

[PLAIN TEXT BODY]:
${plainText || "(none)"}

[TEXT SEGMENTS (CONTEXT)]:
${JSON.stringify(textSegments, null, 2)}`.trim();
};
