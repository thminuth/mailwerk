import { chat } from './ollama-manager/model-manager';

// ─────────────────────────────────────────────────────────────────────────────
// Smart Reply — generates 2–3 short reply suggestions for an email using the
// 'analyzing' LLM role (same model as the email analysis pipeline).
// ─────────────────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT =
  'Du bist ein hilfreicher E-Mail-Assistent. Du formulierst kurze, höfliche und ' +
  'sachliche Antwortvorschläge auf Deutsch. Antworte AUSSCHLIESSLICH mit einem JSON-Array ' +
  'aus genau 3 Strings — ohne Markdown, ohne Erklärungen. Jeder Vorschlag ist eine ' +
  'fertige, direkt sendbare Kurznachricht (1–3 Sätze). Die drei Vorschläge unterscheiden ' +
  'sich im Ton: z.B. zustimmend, neutral/sachlich und nachfragend.';

function buildUserPrompt(emailContent: string, fromName: string): string {
  return [
    `Schreibe 3 mögliche Antworten auf folgende E-Mail von ${fromName}:`,
    '',
    '--- E-MAIL BEGINN ---',
    emailContent,
    '--- E-MAIL ENDE ---',
    '',
    'Antworte nur mit dem JSON-Array im Format ["Vorschlag 1", "Vorschlag 2", "Vorschlag 3"].',
  ].join('\n');
}

export class SmartReplyService {
  /**
   * Generates up to 3 short reply suggestions for the given email content.
   * Falls back to line-splitting when the model returns no valid JSON array.
   */
  async generateReplies(emailContent: string, fromName: string): Promise<string[]> {
    // Keep the context small — replies only need the gist of the mail
    const safeText =
      emailContent.length > 4000 ? emailContent.substring(0, 4000) : emailContent;

    const response = await chat('analyzing', [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(safeText, fromName) },
    ]);

    return this.parseReplies(response);
  }

  private parseReplies(response: string): string[] {
    let cleaned = response.replace(/```json\s?|```/g, '').trim();

    // Try to extract a JSON array
    const match = cleaned.match(/\[[\s\S]*\]/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (Array.isArray(parsed)) {
          const replies = parsed
            .filter((r: unknown) => typeof r === 'string' && r.trim().length > 0)
            .map((r: string) => r.trim())
            .slice(0, 3);
          if (replies.length > 0) return replies;
        }
      } catch {
        /* fall through to line-based parsing */
      }
    }

    // Fallback: treat non-empty lines as individual suggestions
    const lines = cleaned
      .split('\n')
      .map((l) => l.replace(/^[\s\-*\d.)"]+/, '').replace(/["]+$/, '').trim())
      .filter((l) => l.length > 10)
      .slice(0, 3);

    if (lines.length === 0) {
      throw new Error('LLM lieferte keine verwertbaren Antwortvorschläge');
    }
    return lines;
  }
}

export const smartReplyService = new SmartReplyService();