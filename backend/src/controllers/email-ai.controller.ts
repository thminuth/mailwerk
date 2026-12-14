import { Request, Response } from "express";
import fs from "fs";
import * as cheerio from "cheerio";
import { BadRequestError, NotFoundError } from "../utils/errors";
import { EmailStorage } from "./email-storage";
import { smartReplyService } from "../services/smart-reply.service";
import { attachmentSummaryService } from "../services/attachment-summary.service";
import { DocumentAnalyzerService } from "../document-analyzer";

/**
 * Controller for on-demand AI features (Smart Reply, translation, attachment summaries).
 */
export class EmailAiController {
  private documentAnalyzer = new DocumentAnalyzerService();

  constructor(private emailStorage: EmailStorage) {}

  /**
   * Extracts the text used for analysis/translation. Falls back to the
   * text content of the HTML body when the plain-text part is empty.
   */
  private extractAnalyzableText(email: any): string {
    let content: string = email.content || "";
    if (
      (!content || content.trim() === "" || content === "(No text content available)") &&
      email.html_content
    ) {
      try {
        const $ = cheerio.load(email.html_content);
        $("style, script").remove();
        content = $.root().text().replace(/\s+/g, " ").trim();
      } catch {
        /* ignore */
      }
    }
    return content.trim();
  }

  /**
   * GET /api/client/:server/emails/:emailId/smart-replies
   * Generates 2–3 short reply suggestions for the given email.
   */
  async getSmartReplies(req: Request, res: Response): Promise<void> {
    const { emailId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!emailId || isNaN(Number(emailId))) {
      throw new BadRequestError("Valid Email ID is required");
    }
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    const email = await this.emailStorage.getEmailById(serverName, Number(emailId));
    if (!email) {
      throw new NotFoundError("Email");
    }

    // Extract analyzable text (same fallback logic as the analysis pipeline:
    // plain content, otherwise text extracted from the HTML body)
    const content = this.extractAnalyzableText(email);

    if (content.length < 10) {
      throw new BadRequestError("Diese E-Mail enthält keinen für Antwortvorschläge geeigneten Text.");
    }

    const fromName = email.from_name || email.from_address || "Absender";
    const replies = await smartReplyService.generateReplies(content, fromName);

    res.json({ success: true, replies });
  }

  /**
   * POST /api/client/:server/emails/:emailId/translate
   * Translates an email on demand (any mailbox) and stores the translation
   * alongside the original. The analysis fields (categories, summary,
   * priority, ai_analyzed) are intentionally not touched.
   */
  async translateEmail(req: Request, res: Response): Promise<void> {
    const { emailId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!emailId || isNaN(Number(emailId))) {
      throw new BadRequestError("Valid Email ID is required");
    }
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    const email = await this.emailStorage.getEmailById(serverName, Number(emailId));
    if (!email) {
      throw new NotFoundError("Email");
    }

    const content = this.extractAnalyzableText(email);
    if (content.length < 10) {
      throw new BadRequestError("Diese E-Mail enthält keinen für die Übersetzung geeigneten Text.");
    }

    // Same analysis/translation path as the inbox pipeline (language
    // detection + text-node translation with preserved HTML layout).
    const result = await this.documentAnalyzer.analyze(content, email.html_content || undefined);
    const langCode = (result.sprache?.code || "").toLowerCase();
    const langName = result.sprache?.name || undefined;

    if (langCode) {
      await this.emailStorage.updateEmailLanguage(serverName, Number(emailId), langCode, langName);
    }

    if (langCode === "de") {
      res.json({
        success: true,
        translated: false,
        sourceLanguage: "de",
        sourceLanguageName: langName || "Deutsch",
        message: "Die E-Mail ist bereits auf Deutsch; es wurde keine Übersetzung gespeichert.",
      });
      return;
    }

    const translationText = (result.uebersetzung?.text_de || "").trim();
    const translationHtml = (result.uebersetzung?.html_de || "").trim();

    // Persist only after the model returned a complete result. Failed or
    // partial responses leave any existing translation untouched.
    if (!translationText && !translationHtml) {
      res.json({
        success: true,
        translated: false,
        sourceLanguage: langCode || undefined,
        sourceLanguageName: langName,
        message: "Es konnte keine Übersetzung erzeugt werden.",
      });
      return;
    }

    await this.emailStorage.updateEmailTranslation(serverName, Number(emailId), {
      translated_content: translationText || undefined,
      translated_html_content: translationHtml || undefined,
    });

    res.json({
      success: true,
      translated: true,
      sourceLanguage: langCode || undefined,
      sourceLanguageName: langName,
      translatedContent: translationText || null,
      translatedHtmlContent: translationHtml || null,
    });
  }

  /**
   * GET /api/client/:server/attachments/:attachmentId/summary
   * Returns the cached summary for an attachment or generates one
   * (text extraction + LLM summary, result is cached in ai_analysis).
   */
  async getAttachmentSummary(req: Request, res: Response): Promise<void> {
    const { attachmentId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!attachmentId || isNaN(Number(attachmentId))) {
      throw new BadRequestError("Valid Attachment ID is required");
    }
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    const result = await attachmentSummaryService.getOrSummarize(serverName, Number(attachmentId));
    res.json({ success: true, ...result });
  }

  /**
   * GET /api/client/:server/attachments/:attachmentId/ocr
   * Returns the stored OCR text for a scanned attachment, generating it
   * first if needed (tesseract). 404 when OCR does not apply.
   */
  async getAttachmentOcr(req: Request, res: Response): Promise<void> {
    const { attachmentId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!attachmentId || isNaN(Number(attachmentId))) {
      throw new BadRequestError("Valid Attachment ID is required");
    }
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    const result = await attachmentSummaryService.getOrCreateOcrText(serverName, Number(attachmentId));
    if (!result?.ocr_text) {
      throw new NotFoundError("OCR text (no scan detected or OCR unavailable)");
    }
    res.json({
      success: true,
      attachmentId: result.attachmentId,
      fileName: result.fileName,
      ocrText: result.ocr_text,
      pages: result.pages,
      lang: result.lang,
      engine: result.engine,
      hasOcrPdf: !!(result.sandwich_path && fs.existsSync(result.sandwich_path)),
    });
  }

  /**
   * GET /api/client/:server/attachments/:attachmentId/ocr-pdf
   * Downloads the searchable sandwich PDF (ocrmypdf). 404 when absent.
   */
  async getAttachmentOcrPdf(req: Request, res: Response): Promise<void> {
    const { attachmentId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!attachmentId || isNaN(Number(attachmentId))) {
      throw new BadRequestError("Valid Attachment ID is required");
    }
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    const row = await this.emailStorage.getAttachmentOcr(serverName, Number(attachmentId));
    const sandwichPath = row?.sandwich_path;
    if (!sandwichPath || !fs.existsSync(sandwichPath)) {
      throw new NotFoundError("Searchable OCR PDF");
    }
    res.download(sandwichPath, `${attachmentId}.ocr.pdf`);
  }
}