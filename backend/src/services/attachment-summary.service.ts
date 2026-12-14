import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { PDFParse } from "pdf-parse";
import mammoth from "mammoth";
import { chat } from "./ollama-manager/model-manager";
import { EmailStorage, AttachmentOcrRow } from "../controllers/email-storage";

// ─────────────────────────────────────────────────────────────────────────────
// Attachment summary — extracts text from PDF/DOCX/TXT attachments and
// summarizes it with the 'analyzing' LLM role. Results are cached in the
// ai_analysis table (attachment_id + summary) so each attachment is only
// processed once.
//
// Scanned documents (textless PDFs, photos/screenshots of documents) go
// through OCR: pdftoppm renders PDF pages, tesseract (deu+eng) extracts the
// text, ocrmypdf optionally builds a searchable sandwich PDF. OCR results
// are cached in the attachment_ocr table.
//
// Scope rule: scans of mails received BEFORE OCR_CUTOFF_ISO are ignored
// (legacy backlog stays untouched); only newer attachments are OCR-processed.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_EXTRACT_CHARS = 6000;
const MIN_TEXT_CHARS = 20;
const SCAN_TEXT_THRESHOLD = 50;
const OCR_LANGS = "deu+eng";
const OCR_ENGINE = "tesseract";
// Only attachments of mails received on/after this date are OCR-processed.
const OCR_CUTOFF_ISO = "2026-09-16T00:00:00.000Z";
const OCR_TIMEOUT_MS = 300_000;

const SUMMARY_SYSTEM_PROMPT =
  'Du bist ein Assistent, der Dokumente prägnant zusammenfasst. Antworte mit einer ' +
  'Zusammenfassung in höchstens 4 Sätzen auf Deutsch. Keine Einleitung, keine ' +
  'Meta-Kommentare — nur die Zusammenfassung. Falls das Dokument Zahlen, Fristen oder ' +
  'Handlungsaufforderungen enthält, nenne diese explizit.';

const SUMMARY_SYSTEM_PROMPT_OCR =
  SUMMARY_SYSTEM_PROMPT +
  ' Der Text stammt aus einer automatischen Texterkennung (OCR) und kann Erkennungsfehler enthalten.';

export interface AttachmentSummaryResult {
  attachmentId: number;
  fileName: string;
  summary: string | null;
  fromCache: boolean;
  unsupported?: boolean;
  /** 'ocr' when the summary was built from OCR text, 'text' otherwise. */
  source?: "text" | "ocr";
  /** True when a searchable sandwich PDF is available for download. */
  hasOcrPdf?: boolean;
}

export interface AttachmentOcrResult extends AttachmentOcrRow {
  attachmentId: number;
  fileName: string;
}

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"];

function isPdf(name: string, mime: string): boolean {
  return name.endsWith(".pdf") || mime === "application/pdf";
}

function isImage(name: string, mime: string): boolean {
  return mime.startsWith("image/") || IMAGE_EXTS.some((ext) => name.endsWith(ext));
}

class AttachmentSummaryService {
  private storage = new EmailStorage();
  private binCache: Record<string, boolean> = {};

  /** Returns the cached summary or generates a new one (extract → LLM → cache). */
  async getOrSummarize(serverName: string, attachmentId: number): Promise<AttachmentSummaryResult> {
    const attachment = await this.storage.getAttachment(attachmentId, serverName);
    if (!attachment) {
      throw new Error(`Attachment ${attachmentId} not found`);
    }

    const result: AttachmentSummaryResult = {
      attachmentId,
      fileName: attachment.file_name,
      summary: null,
      fromCache: false,
    };

    // 1. Return cached summary if available
    const cached = await this.storage.getAttachmentAnalysis(serverName, attachmentId);
    if (cached) {
      const ocrRow = await this.storage.getAttachmentOcr(serverName, attachmentId).catch(() => null);
      return {
        ...result,
        summary: cached,
        fromCache: true,
        source: ocrRow ? "ocr" : "text",
        hasOcrPdf: !!(ocrRow?.sandwich_path && fs.existsSync(ocrRow.sandwich_path)),
      };
    }

    // 2. Extract text from the file
    let text: string | null = null;
    let source: "text" | "ocr" = "text";
    try {
      text = await this.extractText(attachment.file_path, attachment.mime_type, attachment.file_name);
    } catch (err) {
      console.error(`[AttSummary] Extraction failed for ${attachment.file_name}:`, err);
    }

    // 3. Fallback: OCR for scans (textless PDFs / document images)
    if (!text || text.trim().length < MIN_TEXT_CHARS) {
      const ocrText = await this.tryOcr(serverName, attachment).catch((err) => {
        console.error(`[AttSummary] OCR failed for ${attachment.file_name}:`, err?.message || err);
        return null;
      });
      if (ocrText && ocrText.trim().length >= MIN_TEXT_CHARS) {
        text = ocrText;
        source = "ocr";
      }
    }

    if (!text || text.trim().length < MIN_TEXT_CHARS) {
      return { ...result, unsupported: true };
    }

    // 4. Summarize via LLM
    const safeText =
      text.length > MAX_EXTRACT_CHARS ? text.substring(0, MAX_EXTRACT_CHARS) : text;

    const response = await chat('analyzing', [
      { role: 'system', content: source === "ocr" ? SUMMARY_SYSTEM_PROMPT_OCR : SUMMARY_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `Fasse folgendes Dokument ("${attachment.file_name}") zusammen:\n\n${safeText}`,
      },
    ]);

    const summary = response.replace(/```[a-z]*\s?/g, '').trim() || null;
    if (!summary) {
      return { ...result, unsupported: true };
    }

    // 5. Cache the result
    await this.storage.saveAttachmentAnalysis(serverName, attachment.email_id ?? null, attachmentId, summary);

    const ocrRow = source === "ocr"
      ? await this.storage.getAttachmentOcr(serverName, attachmentId).catch(() => null)
      : null;

    return {
      ...result,
      summary,
      source,
      hasOcrPdf: !!(ocrRow?.sandwich_path && fs.existsSync(ocrRow.sandwich_path)),
    };
  }

  /**
   * Returns the stored OCR text for an attachment, generating it first if
   * needed (lazy). Returns null when OCR does not apply (old mail, no
   * binaries, unsupported type, no text found).
   */
  async getOrCreateOcrText(serverName: string, attachmentId: number): Promise<AttachmentOcrResult | null> {
    const attachment = await this.storage.getAttachment(attachmentId, serverName);
    if (!attachment) {
      throw new Error(`Attachment ${attachmentId} not found`);
    }

    const stored = await this.storage.getAttachmentOcr(serverName, attachmentId).catch(() => null);
    if (stored?.ocr_text) {
      return { ...stored, attachmentId, fileName: attachment.file_name };
    }

    const ocrText = await this.tryOcr(serverName, attachment);
    if (!ocrText) return null;

    const fresh = await this.storage.getAttachmentOcr(serverName, attachmentId).catch(() => null);
    if (!fresh?.ocr_text) return null;
    return { ...fresh, attachmentId, fileName: attachment.file_name };
  }

  // ── OCR ──────────────────────────────────────────────────────────────────

  /**
   * Runs OCR when applicable. Returns the extracted text or null.
   * Skips: mails received before OCR_CUTOFF_ISO, missing binaries,
   * non-PDF/non-image types. Persists text (+ sandwich PDF) in attachment_ocr.
   */
  private async tryOcr(
    serverName: string,
    attachment: { id: number; email_id: number; file_name: string; file_path: string; mime_type: string }
  ): Promise<string | null> {
    // Cache first: an existing OCR row is reused, never recomputed.
    try {
      const stored = await this.storage.getAttachmentOcr(serverName, attachment.id);
      if (stored?.ocr_text && stored.ocr_text.trim().length >= MIN_TEXT_CHARS) {
        return stored.ocr_text;
      }
    } catch { /* fall through to fresh OCR */ }

    const resolvedPath = this.resolveFilePath(attachment.file_path);
    if (!resolvedPath) return null;

    const lowerName = (attachment.file_name || "").toLowerCase();
    const mime = (attachment.mime_type || "").toLowerCase();
    const pdf = isPdf(lowerName, mime);
    const img = !pdf && isImage(lowerName, mime);
    if (!pdf && !img) return null;

    // Cutoff: ignore scans of old mails (received before 2026-09-16)
    if (attachment.email_id) {
      try {
        const email = await this.storage.getEmailById(serverName, attachment.email_id);
        if (email?.received_date && !this.isOnOrAfterCutoff(email.received_date)) {
          console.log(`[AttOcr] Skipping ${attachment.file_name}: mail predates OCR cutoff.`);
          return null;
        }
      } catch {
        /* fail-open: process when the date cannot be determined */
      }
    }

    // Binaries must exist (installed on host / baked into k3s image)
    if (!this.hasBin("tesseract") || (pdf && !this.hasBin("pdftoppm"))) {
      console.warn(`[AttOcr] Skipping ${attachment.file_name}: tesseract/pdftoppm not installed.`);
      return null;
    }

    const workDir = path.join(process.cwd(), "data", "temp", "ocr", String(attachment.id));
    fs.mkdirSync(workDir, { recursive: true });
    try {
      let pages: string[];
      if (pdf) {
        pages = this.renderPdfPages(resolvedPath, workDir);
      } else {
        pages = [resolvedPath];
      }
      if (pages.length === 0) return null;

      const chunks: string[] = [];
      for (const page of pages) {
        try {
          // Pipe image bytes via stdin ("stdin stdout") instead of passing the
          // file path: robust against spaces/unicode in paths and against
          // tesseract builds with broken file-argument handling.
          const imgBuf = fs.readFileSync(page);
          const out = execFileSync("tesseract", ["stdin", "stdout", "-l", OCR_LANGS, "--psm", "1"], {
            input: imgBuf,
            encoding: "utf-8",
            timeout: OCR_TIMEOUT_MS,
            maxBuffer: 64 * 1024 * 1024,
          });
          if (out && out.trim()) chunks.push(out.trim());
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[AttOcr] tesseract failed for ${path.basename(page)}:`, msg);
        }
      }

      const ocrText = chunks.join("\n\n").trim();
      if (ocrText.length < MIN_TEXT_CHARS) return null;

      // Best-effort searchable sandwich PDF
      const sandwichPath = await this.buildSandwichPdf(resolvedPath, pdf, workDir).catch((err) => {
        console.warn(`[AttOcr] Sandwich PDF skipped for ${attachment.file_name}:`, err?.message || err);
        return null;
      });

      await this.storage.saveAttachmentOcr(serverName, attachment.id, {
        ocr_text: ocrText,
        pages: pages.length,
        lang: OCR_LANGS,
        engine: OCR_ENGINE,
        sandwich_path: sandwichPath,
      });

      console.log(`[AttOcr] OCR done for ${attachment.file_name}: ${pages.length} page(s), ${ocrText.length} chars.`);
      return ocrText;
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  }

  /** Renders PDF pages to PNG files via pdftoppm; returns page image paths. */
  private renderPdfPages(pdfPath: string, workDir: string): string[] {
    const prefix = path.join(workDir, "page");
    execFileSync("pdftoppm", ["-png", "-r", "300", pdfPath, prefix], {
      timeout: OCR_TIMEOUT_MS,
    });
    return fs
      .readdirSync(workDir)
      .filter((f) => f.startsWith("page") && f.endsWith(".png"))
      .sort()
      .map((f) => path.join(workDir, f));
  }

  /**
   * Builds a searchable sandwich PDF via ocrmypdf next to the original file
   * (<basename>.ocr.pdf). Returns the path or null (skipped/failed).
   */
  private async buildSandwichPdf(
    originalPath: string,
    isPdf: boolean,
    workDir: string
  ): Promise<string | null> {
    if (!this.hasBin("ocrmypdf")) {
      console.log("[AttOcr] ocrmypdf not installed — skipping sandwich PDF.");
      return null;
    }
    const dir = path.dirname(originalPath);
    const base = path.basename(originalPath).replace(/\.[^.]+$/, "");
    const outPath = path.join(dir, `${base}.ocr.pdf`);
    if (fs.existsSync(outPath)) return outPath;

    const tmpOut = path.join(workDir, "sandwich.pdf");
    const args = isPdf
      ? ["--language", "deu+eng", "--output-type", "pdf", "--jobs", "1", originalPath, tmpOut]
      : ["--language", "deu+eng", "--output-type", "pdf", "--jobs", "1", "--image-dpi", "300", originalPath, tmpOut];
    execFileSync("ocrmypdf", args, { timeout: OCR_TIMEOUT_MS });
    if (!fs.existsSync(tmpOut)) return null;
    fs.copyFileSync(tmpOut, outPath);
    return outPath;
  }

  private hasBin(bin: string): boolean {
    if (!(bin in this.binCache)) {
      // Probe args differ per tool (pdftoppm has no --version flag).
      const probeArgs: Record<string, string[]> = {
        tesseract: ["--version"],
        pdftoppm: ["-v"],
        ocrmypdf: ["--version"],
      };
      try {
        execFileSync(bin, probeArgs[bin] || ["--version"], { stdio: "ignore", timeout: 15000 });
        this.binCache[bin] = true;
      } catch {
        this.binCache[bin] = false;
      }
    }
    return Boolean(this.binCache[bin]);
  }

  private isOnOrAfterCutoff(receivedDate: unknown): boolean {
    const cutoff = Date.parse(OCR_CUTOFF_ISO);
    let ts: number = NaN;
    if (typeof receivedDate === "number") {
      ts = receivedDate;
    } else if (typeof receivedDate === "string") {
      const asNum = parseFloat(receivedDate);
      ts = !isNaN(asNum) && /^\d+(\.\d+)?$/.test(receivedDate.trim()) ? asNum : Date.parse(receivedDate);
    }
    if (isNaN(ts)) return true; // fail-open
    return ts >= cutoff;
  }

  /** Extracts plain text from supported file types; null for unsupported ones. */
  private async extractText(
    filePath: string | undefined,
    mimeType: string | undefined,
    fileName: string | undefined
  ): Promise<string | null> {
    const resolvedPath = this.resolveFilePath(filePath);
    if (!resolvedPath) return null;

    const lowerName = (fileName || '').toLowerCase();
    const mime = (mimeType || '').toLowerCase();

    // PDF (pdf-parse v2: class-based API)
    if (isPdf(lowerName, mime)) {
      const dataBuffer = fs.readFileSync(resolvedPath);
      const parser = new PDFParse({ data: dataBuffer });
      const result = await parser.getText();
      return result.text ? result.text.trim() : null;
    }

    // Word (.docx)
    if (
      lowerName.endsWith('.docx') ||
      mime.includes('wordprocessingml') ||
      mime === 'application/msword'
    ) {
      const result = await mammoth.extractRawText({ path: resolvedPath });
      return result.value ? result.value.trim() : null;
    }

    // Plain text formats
    if (
      /\.(txt|md|csv|log|json|xml|html?)$/.test(lowerName) ||
      mime.startsWith('text/')
    ) {
      return fs.readFileSync(resolvedPath, 'utf-8');
    }

    // Images without text layer are handled via OCR (tryOcr); archives etc. → null
    if (isImage(lowerName, mime)) return null;

    // Unsupported (archives, etc.)
    return null;
  }

  /**
   * Resolves an attachment path. Handles stale absolute paths recorded while the
   * project lived at a different location by re-resolving the part after "/data/"
   * against the current working directory.
   */
  private resolveFilePath(filePath: string | undefined): string | null {
    if (!filePath) return null;
    if (fs.existsSync(filePath)) return filePath;

    const marker = "/data/";
    const idx = filePath.lastIndexOf(marker);
    if (idx !== -1) {
      const candidate = path.join(process.cwd(), filePath.substring(idx + 1));
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }
}

export const attachmentSummaryService = new AttachmentSummaryService();
