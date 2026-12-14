import * as cheerio from "cheerio";
import { getModelConfig, chat, getMaxPredictTokens } from "./services/ollama-manager/model-manager";
import { AnalysisError } from "./services/analysis-error";
import {
  DOCUMENT_ANALYSIS_SYSTEM_PROMPT,
  LANGUAGE_DETECTION_SYSTEM_PROMPT,
  getDocumentAnalysisUserPrompt,
} from "./prompts/analyzer.promptsv3";

export interface DocumentAnalysisResult {
  sprache?: {
    code?: string;
    name?: string;
  };
  kategorien?: string[];
  intention?: string;
  aktion?: {
    erforderlich?: boolean;
    beschreibung?: string;
  };
  zusammenfassung?: string;
  priorität?: string;
  uebersetzung?: {
    text_de?: string;
    html_de?: string;
    segmente_de?: string[];
  } | null;
  [key: string]: unknown;
}

interface DomTextNode {
  type: string;
  data?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Invisible padding characters — regexes are built programmatically (instead
// of literal \uXXXX escapes) so the source stays ASCII-safe and the character
// classes cannot be mangled by editors or file transfers.
// ─────────────────────────────────────────────────────────────────────────────

function codepointsFromRanges(ranges: Array<[number, number]>): string {
  let out = "";
  for (const [from, to] of ranges) {
    for (let cp = from; cp <= to; cp++) {
      out += String.fromCharCode(cp);
    }
  }
  return out;
}

/** Full padding set used for language-detection cleanup (incl. separators). */
const PADDING_CHARS = codepointsFromRanges([
  [0x00a0, 0x00a0], // no-break space
  [0x034f, 0x034f], // combining grapheme joiner
  [0x00ad, 0x00ad], // soft hyphen
  [0x200b, 0x200f], // zero-width chars + LRM/RLM
  [0x2028, 0x202f], // line/paragraph separators + narrow no-break space
  [0x2060, 0x206f], // word joiner + invisible operators
  [0xfeff, 0xfeff], // zero-width no-break space (BOM)
]);
const PADDING_RE = new RegExp("[" + PADDING_CHARS + "]+", "g");

/** Core invisible set used to decide whether a DOM text node is translatable. */
const INVISIBLE_CHARS = codepointsFromRanges([
  [0x00a0, 0x00a0],
  [0x034f, 0x034f],
  [0x00ad, 0x00ad],
  [0x200b, 0x200d], // zero-width space, joiner, BWP
  [0xfeff, 0xfeff],
]);
const INVISIBLE_RE = new RegExp("[" + INVISIBLE_CHARS + "]", "g");

function sanitizeAndParseJson<T = unknown>(raw: string): T {
  if (!raw || typeof raw !== "string") {
    throw new Error("Empty JSON input");
  }

  let text = raw.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/g, "").trim();

  try {
    return JSON.parse(text) as T;
  } catch (e) {}

  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    text = text.substring(firstBrace, lastBrace + 1);
  }

  try {
    return JSON.parse(text) as T;
  } catch (e) {}

  // Escape unescaped control characters
  let inString = false;
  let isEscaped = false;
  let buffer = "";

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (!char) continue;
    const code = text.charCodeAt(i);

    if (inString) {
      if (isEscaped) {
        buffer += char;
        isEscaped = false;
      } else if (char === "\\") {
        buffer += char;
        isEscaped = true;
      } else if (char === "\"") {
        inString = false;
        buffer += char;
      } else if (char === "\n") {
        buffer += "\\n";
      } else if (char === "\r") {
        buffer += "\\r";
      } else if (char === "\t") {
        buffer += "\\t";
      } else if (code < 32) {
        // drop
      } else {
        buffer += char;
      }
    } else {
      if (char === "\"") {
        inString = true;
      }
      buffer += char;
    }
  }

  try {
    return JSON.parse(buffer) as T;
  } catch (e) {
    const cleaned = buffer.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(cleaned) as T;
  }
}

/**
 * Strips invisible padding characters, URLs, email addresses, and order/number codes
 * so the language detection LLM evaluates actual prose sentences.
 */
function cleanTextForLanguageDetection(raw: string): string {
  return raw
    .replace(PADDING_RE, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, " ")
    .replace(/\b\d[\d\-/.:#]{2,}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Builds a clean, representative prose sample (~900 chars) from HTML text segments
 * and/or plain text for dedicated language detection.
 */
function buildLanguageSample(plainText: string, textSegments: string[], maxLength = 900): string {
  const candidates: string[] = [];
  if (textSegments.length > 0) {
    candidates.push(...textSegments);
  }
  if (plainText) {
    candidates.push(...plainText.split(/\r?\n+/));
  }

  const seen = new Set<string>();
  const proseSnippets: string[] = [];
  const shortSnippets: string[] = [];

  for (const raw of candidates) {
    const cleaned = cleanTextForLanguageDetection(raw);
    if (!cleaned || !/\p{L}/u.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const words = cleaned.split(" ").filter((w) => /\p{L}/u.test(w));
    if (words.length >= 3 && cleaned.length >= 15) {
      proseSnippets.push(cleaned);
    } else if (words.length >= 2) {
      shortSnippets.push(cleaned);
    }
  }

  let sample = "";
  for (const snippet of proseSnippets) {
    if (sample.length >= maxLength) break;
    sample = sample ? `${sample}\n${snippet}` : snippet;
  }

  if (sample.length < 200) {
    for (const snippet of shortSnippets) {
      if (sample.length >= maxLength) break;
      sample = sample ? `${sample}\n${snippet}` : snippet;
    }
  }

  if (!sample && plainText) {
    sample = cleanTextForLanguageDetection(plainText);
  }

  return sample.length > maxLength ? sample.substring(0, maxLength).trim() : sample;
}

/**
 * Dedicated lightweight LLM call for language detection only (no translation task,
 * so the model has no shortcut bias toward returning "de").
 */
async function detectLanguageWithLlm(sample: string): Promise<{ code: string; name: string } | null> {
  if (!sample || sample.length < 10) return null;
  try {
    const raw = await chat(
      "analyzing",
      [
        { role: "system", content: LANGUAGE_DETECTION_SYSTEM_PROMPT },
        { role: "user", content: sample },
      ],
      { temperature: 0, format: "json" }
    );
    const parsed = sanitizeAndParseJson<{ code?: string; name?: string }>(raw);
    const code = (parsed?.code || "").trim().toLowerCase();
    if (/^[a-z]{2}$/.test(code)) {
      const name = (parsed?.name || "").trim() || code.toUpperCase();
      console.log(`[Analyzer] Pre-detected language: ${code} (${name}) from ${sample.length} cleaned chars.`);
      return { code, name };
    }
  } catch (err) {
    console.warn("[Analyzer] Dedicated language detection failed, falling back to combined call:", err);
  }
  return null;
}

/**
 * Returns false for invisible preheader padding, separator/punctuation-only
 * snippets, or bare URLs so they stay untouched in the DOM without wasting tokens.
 */
function isTranslatableSegment(raw: string): boolean {
  const cleaned = raw.replace(INVISIBLE_RE, "").trim();
  if (!cleaned) return false;
  if (/^https?:\/\/\S+$/i.test(cleaned)) return false;
  return /\p{L}/u.test(cleaned);
}

// ─────────────────────────────────────────────────────────────────────────────
// Chunked segment translation (dedicated "translation" model role)
//
// The single combined analysis+translation call used to overflow the model's
// output limits: HTML-heavy mails need far more output tokens than num_predict
// (and the remaining context window) allow, so the JSON got truncated or small
// models echoed the source segments verbatim. Translation therefore runs as
// separate chunked calls, each sized to stay safely inside the token limits,
// with per-item validation and a bounded retry for empty/echoed results.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Conservative caps for a single translation chunk. Empirically, small local
 * models (qwen3:4b) handle ~20-item JSON arrays reliably, while 30+ item
 * arrays make them drop items ("length mismatch") or echo the whole array
 * verbatim. The token budget additionally guards chunks made of long prose
 * segments, so a chunk's translated output always stays well below the
 * num_predict cap where truncation could corrupt the JSON.
 */
const MAX_CHUNK_OUTPUT_TOKENS = 800;
const MAX_CHUNK_ITEMS = 20;

/**
 * Conservative output-token estimate for translating one segment into German:
 * German is typically ~15% longer than English and small models need ~3.2
 * chars per token; +4 tokens cover JSON quoting/commas per item.
 */
function estimateSegmentOutputTokens(segment: string): number {
  return Math.ceil((segment.length * 1.15) / 3.2) + 4;
}

/** Per-chunk output budget derived from the hard Ollama num_predict cap. */
function translationChunkBudget(): number {
  return Math.min(Math.floor(getMaxPredictTokens() * 0.6), MAX_CHUNK_OUTPUT_TOKENS);
}

/**
 * Groups segments into chunks that respect both the item cap and the token
 * budget (greedy packing, whole segments only — a single huge segment gets a
 * chunk of its own).
 */
function packSegmentsIntoChunks(segments: string[], budgetTokens: number): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let currentTokens = 0;
  for (const seg of segments) {
    const segTokens = estimateSegmentOutputTokens(seg);
    const exceedsTokens = currentTokens + segTokens > budgetTokens;
    const exceedsItems = current.length >= MAX_CHUNK_ITEMS;
    if (current.length > 0 && (exceedsTokens || exceedsItems)) {
      chunks.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(seg);
    currentTokens += segTokens;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Truncates the segment list (whole items only) to a total character budget —
 * used for the read-only context in the analysis prompt so the input always
 * fits into num_ctx alongside the plain-text body.
 */
function capSegmentChars(segments: string[], maxChars: number): string[] {
  const out: string[] = [];
  let total = 0;
  for (const seg of segments) {
    if (total + seg.length > maxChars) break;
    out.push(seg);
    total += seg.length;
  }
  return out;
}

const SEGMENT_CHUNK_SYSTEM_PROMPT =
  "You are a professional translator. Translate every string in the user's JSON array into natural German. Keep proper names, brands, product names, email addresses, numbers, URLs, and code identifiers unchanged. Output ONLY a valid JSON array of strings with the EXACT same length and order.";

const SEGMENT_CHUNK_RETRY_SYSTEM_PROMPT =
  "You are a professional translator. The strings in the user's JSON array were previously returned UNCHANGED instead of translated. Translate every string into natural German now. If a string is a brand, product name, person name, URL, email address, or code identifier, keep it unchanged; otherwise you MUST translate it into German. Output ONLY a valid JSON array of strings with the EXACT same length and order.";

/**
 * Translates one chunk of segments via the dedicated "translation" model.
 * Returns null when the response was not a usable JSON array of equal length
 * (parse error, truncation, mismatch) — callers then retry or keep originals.
 */
async function translateSegmentChunk(chunk: string[], retry = false): Promise<string[] | null> {
  try {
    const raw = await chat("translation", [
      { role: "system", content: retry ? SEGMENT_CHUNK_RETRY_SYSTEM_PROMPT : SEGMENT_CHUNK_SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(chunk) },
    ]);
    const parsed = sanitizeAndParseJson<string[]>(raw);
    if (Array.isArray(parsed) && parsed.length === chunk.length) {
      // Non-string items become empty strings so validation flags them for retry.
      return parsed.map((item) => (typeof item === "string" ? item : ""));
    }
    console.warn(
      `[Analyzer] Chunk translation length mismatch (${Array.isArray(parsed) ? parsed.length : "non-array"} vs ${chunk.length}), keeping original chunk.`
    );
  } catch (err) {
    console.warn("[Analyzer] Chunk translation failed:", (err as Error)?.message || err);
  }
  return null;
}

/**
 * True when a translated item must be retried: empty/invalid output, or an
 * exact echo of a segment that has enough letters to be translatable prose.
 * Short names and brands (e.g. "IBM", "AI++") are accepted unchanged without
 * wasting a retry.
 */
function needsItemRetry(source: string, output: string): boolean {
  const s = (source || "").trim();
  const o = (output || "").trim();
  if (!o) return true;
  if (o !== s) return false;
  const letters = (s.match(/\p{L}/gu) || []).length;
  return letters >= 4;
}

/**
 * Chunked segment translation with per-item validation:
 * 1. translate all chunks (sized to the token budget so nothing truncates)
 * 2. collect empty/echoed items and retry them once with a stricter prompt
 * 3. anything still untranslated keeps its original text (never blanked)
 */
async function translateSegmentsValidated(segments: string[]): Promise<string[]> {
  const result: string[] = [...segments];
  const budget = translationChunkBudget();
  const chunks = packSegmentsIntoChunks(segments, budget);

  const failed: number[] = [];
  let index = 0;
  for (const chunk of chunks) {
    const translated = await translateSegmentChunk(chunk);
    if (translated) {
      chunk.forEach((_, i) => {
        result[index + i] = translated[i]!;
      });
    }
    chunk.forEach((seg, i) => {
      const out = translated ? translated[i]! : "";
      if (needsItemRetry(seg, out)) failed.push(index + i);
    });
    index += chunk.length;
  }

  if (failed.length > 0) {
    console.log(`[Analyzer] ${failed.length}/${segments.length} segment(s) empty or echoed — retrying.`);
    const retryChunks = packSegmentsIntoChunks(
      failed.map((i) => segments[i]!),
      budget
    );
    let retryIndex = 0;
    for (const chunk of retryChunks) {
      const translated = await translateSegmentChunk(chunk, true);
      if (translated) {
        chunk.forEach((_, i) => {
          const globalIndex = failed[retryIndex + i]!;
          const candidate = translated[i]!;
          if (!needsItemRetry(segments[globalIndex]!, candidate)) {
            result[globalIndex] = candidate;
          } else {
            console.warn(
              `[Analyzer] Segment still echoed after retry — keeping original: "${segments[globalIndex]!.slice(0, 60)}"`
            );
          }
        });
      } else {
        console.warn(`[Analyzer] Retry chunk failed — keeping ${chunk.length} original segment(s).`);
      }
      retryIndex += chunk.length;
    }
  }

  return result;
}

/**
 * Translates the plain-text body via the dedicated "translation" model.
 * Retries once when the model echoes the source; returns undefined on failure
 * (then no text translation is stored at all instead of English-as-German).
 */
async function translatePlainTextToGerman(plainText: string): Promise<string | undefined> {
  const trimmed = plainText?.trim();
  if (!trimmed) return undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const translated = await chat("translation", [
        {
          role: "system",
          content:
            "You are a professional translator. Translate the following email text into natural German. Keep URLs, email addresses, proper names, and numbers unchanged. Output ONLY the German translation.",
        },
        { role: "user", content: trimmed },
      ]);
      const cleaned = (translated || "").trim();
      if (cleaned && cleaned !== trimmed) {
        return cleaned;
      }
      console.warn(
        `[Analyzer] Plain-text translation attempt ${attempt} returned empty/echoed${attempt < 2 ? " — retrying." : " — giving up."}`
      );
    } catch (err) {
      console.warn("[Analyzer] Plain-text translation failed:", (err as Error)?.message || err);
      break;
    }
  }
  return undefined;
}

export class DocumentAnalyzerService {

  /**
   * Analyzes the document with a single small JSON call (language, categories,
   * summary — no translation burden), then translates all text nodes in
   * validated chunks through the dedicated "translation" model while keeping
   * 100% of HTML structure, images, CSS, and layout intact.
   */
  async analyze(plainText: string, htmlContent?: string): Promise<DocumentAnalysisResult> {
    const config = getModelConfig("analyzing");
    console.log(`[Analyzer] ${config.provider}/${config.name}`);

    // 1. Extract text nodes from HTML DOM using Cheerio (ignoring style & script)
    let $html: cheerio.CheerioAPI | null = null;
    const nodes: DomTextNode[] = [];
    const textSegments: string[] = [];

    if (htmlContent && htmlContent.trim().length > 0) {
      try {
        // Cheerio 1.x: parse5 parser has no decodeEntities option; it decodes
        // entities on parse and re-escapes them on serialization.
        const root = cheerio.load(htmlContent);
        $html = root;
        root("*").contents().each((_: number, el: unknown) => {
          const domNode = el as DomTextNode;
          if (domNode.type === "text") {
            const parentTag = root(domNode as any).parent().prop("tagName")?.toLowerCase();
            if (parentTag === "style" || parentTag === "script") return;
            const text = domNode.data ?? "";
            if (isTranslatableSegment(text)) {
              nodes.push(domNode);
              textSegments.push(text.trim());
            }
          }
        });
      } catch (err) {
        console.warn("[Analyzer] Cheerio HTML parse warning:", err);
      }
    }

    const safePlainText = plainText ? (plainText.length > 4000 ? plainText.substring(0, 4000) : plainText) : "";
    // Translation scope. Chunks are packed by token budget, so raising the cap
    // from 150 to 250 costs only a few extra (safe) model calls for huge mails
    // instead of silently leaving the tail of the mail untranslated.
    const safeSegments = textSegments.slice(0, 250);
    // Read-only context for the analysis call, capped so the whole prompt
    // (system + plain text + segments) always fits into num_ctx with room
    // left for the small JSON response.
    const contextSegments = capSegmentChars(safeSegments, 12000);

    try {
      // 1b. Dedicated language detection on cleaned prose sample before analysis
      const langSample = buildLanguageSample(safePlainText, safeSegments);
      const preDetectedLang = await detectLanguageWithLlm(langSample);

      // 2. Analysis-only call: small, JSON-constrained output that cannot
      // truncate. Translation never happens here (see chunked translation below).
      const userPrompt = getDocumentAnalysisUserPrompt(safePlainText, contextSegments, preDetectedLang);
      const responseContent = await chat("analyzing", [
        { role: "system", content: DOCUMENT_ANALYSIS_SYSTEM_PROMPT },
        { role: "user", content: userPrompt }
      ], { format: "json" });

      console.log(`[Analyzer Raw Output]:\n${responseContent}\n[Analyzer End Raw Output]`);

      let parsed: DocumentAnalysisResult;
      try {
        parsed = sanitizeAndParseJson<DocumentAnalysisResult>(responseContent);
      } catch (parseErr) {
        throw new AnalysisError(
          "invalid_response",
          `Analyse-Antwort ist kein gültiges JSON: ${(parseErr as Error)?.message || parseErr}`
        );
      }

      // Authoritative language from dedicated step (falls back to combined output if unavailable)
      if (preDetectedLang?.code) {
        parsed.sprache = {
          code: preDetectedLang.code,
          name: preDetectedLang.name || parsed.sprache?.name || preDetectedLang.code.toUpperCase(),
        };
      }

      // Translations are never taken from the analysis response (the model is
      // no longer asked for them); build them from scratch below.
      parsed.uebersetzung = null;

      // Never translate German: no "translation" into German.
      const detectedLang = (parsed.sprache?.code || "").toLowerCase();
      if (detectedLang && detectedLang !== "de") {
        const translatedPlain = await translatePlainTextToGerman(safePlainText);

        if ($html && nodes.length > 0 && safeSegments.length > 0) {
          const translatedSegs = await translateSegmentsValidated(safeSegments);
          const anyTranslated = translatedSegs.some((seg, i) => seg !== safeSegments[i]);
          if (translatedPlain || anyTranslated) {
            parsed.uebersetzung = {
              ...(translatedPlain ? { text_de: translatedPlain } : {}),
              segmente_de: translatedSegs,
            };
          }
        } else if (translatedPlain) {
          parsed.uebersetzung = { text_de: translatedPlain };
        }
      }

      // A non-German mail always needs a translation. If the model produced
      // neither text nor HTML translation, the analysis is incomplete and must
      // be retried later (classified by the analysis queue).
      if (detectedLang && detectedLang !== "de" && !parsed.uebersetzung) {
        throw new AnalysisError(
          "incomplete_response",
          `Übersetzung unvollständig: Für die erkannte Sprache "${detectedLang}" konnte weder Text noch HTML übersetzt werden.`
        );
      }

      // 3. Inject translated segments back into the exact original HTML DOM
      if (parsed.uebersetzung?.segmente_de && Array.isArray(parsed.uebersetzung.segmente_de) && $html && nodes.length > 0) {
        const segs = parsed.uebersetzung.segmente_de;
        nodes.forEach((node, i) => {
          const seg = segs[i];
          // Never blank a node: skip empty results so the original text survives.
          if (seg != null && typeof seg === "string" && seg.trim() !== "") {
            node.data = seg;
          }
        });

        // Reconstructed HTML with 100% original layout, CSS, buttons, tables, and <img> tags!
        parsed.uebersetzung.html_de = $html.html();
      }
      // NOTE: no fallback that copies the original HTML into html_de — that
      // falsely marked mails (esp. German ones) as translated.

      return parsed;

    } catch (error) {
      console.error(`Fehler bei der Dokumentenanalyse (${config.provider}):`, error);
      throw error;
    }
  }
}
