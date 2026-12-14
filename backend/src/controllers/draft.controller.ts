import { Request, Response } from "express";
import dbManager from "../db";
import { BadRequestError, NotFoundError } from "../utils/errors";

export interface DraftRow {
  id: number;
  to_address: string | null;
  cc_address: string | null;
  bcc_address: string | null;
  subject: string | null;
  content: string | null;
  html_content: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface DraftInput {
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  subject?: unknown;
  content?: unknown;
  htmlContent?: unknown;
}

/**
 * CRUD controller for locally stored email drafts (per server database).
 */
export class DraftController {
  /** Resolves the per-server database from the :server route param. */
  private async getDb(req: Request) {
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }
    const db = await dbManager.getServerDb(serverName);
    return { db, serverName };
  }

  /** Extracts draft fields from the request body (all optional). */
  private extractDraftFields(body: unknown) {
    const b = (typeof body === "object" && body !== null ? body : {}) as DraftInput;
    return {
      to_address: typeof b.to === "string" ? b.to : undefined,
      cc_address: typeof b.cc === "string" ? b.cc : undefined,
      bcc_address: typeof b.bcc === "string" ? b.bcc : undefined,
      subject: typeof b.subject === "string" ? b.subject : undefined,
      content: typeof b.content === "string" ? b.content : undefined,
      html_content: typeof b.htmlContent === "string" ? b.htmlContent : undefined,
    };
  }

  async listDrafts(req: Request, res: Response): Promise<void> {
    const { db } = await this.getDb(req);
    db.all(
      "SELECT * FROM drafts ORDER BY updated_at DESC",
      (err: Error | null, rows: DraftRow[]) => {
        if (err) throw err;
        res.json({ success: true, count: rows.length, drafts: rows || [] });
      }
    );
  }

  async getDraft(req: Request, res: Response): Promise<void> {
    const { db } = await this.getDb(req);
    const draftId = Number(req.params.draftId);
    if (!draftId || isNaN(draftId)) {
      throw new BadRequestError("Valid Draft ID is required");
    }

    db.get(
      "SELECT * FROM drafts WHERE id = ?",
      [draftId],
      (err: Error | null, row: DraftRow | undefined) => {
        if (err) throw err;
        if (!row) throw new NotFoundError("Draft");
        res.json({ success: true, draft: row });
      }
    );
  }

  async createDraft(req: Request, res: Response): Promise<void> {
    const { db } = await this.getDb(req);
    const fields = this.extractDraftFields(req.body);

    db.run(
      `INSERT INTO drafts (to_address, cc_address, bcc_address, subject, content, html_content)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        fields.to_address ?? null,
        fields.cc_address ?? null,
        fields.bcc_address ?? null,
        fields.subject ?? null,
        fields.content ?? null,
        fields.html_content ?? null,
      ],
      function (this: { lastID: number }, err: Error | null) {
        if (err) throw err;
        res.json({ success: true, message: "Entwurf gespeichert.", draftId: this.lastID });
      }
    );
  }

  async updateDraft(req: Request, res: Response): Promise<void> {
    const { db } = await this.getDb(req);
    const draftId = Number(req.params.draftId);
    if (!draftId || isNaN(draftId)) {
      throw new BadRequestError("Valid Draft ID is required");
    }

    const fields = this.extractDraftFields(req.body);
    // Only update the fields that were actually provided
    const updates: string[] = [];
    const params: (string | number)[] = [];
    for (const [column, value] of Object.entries(fields)) {
      if (value !== undefined) {
        updates.push(`${column} = ?`);
        params.push(value);
      }
    }

    if (updates.length === 0) {
      throw new BadRequestError("No updatable draft fields provided");
    }
    updates.push("updated_at = CURRENT_TIMESTAMP");
    params.push(draftId);

    db.run(
      `UPDATE drafts SET ${updates.join(", ")} WHERE id = ?`,
      params,
      function (this: { changes: number }, err: Error | null) {
        if (err) throw err;
        if (this.changes === 0) throw new NotFoundError("Draft");
        res.json({ success: true, message: "Entwurf aktualisiert." });
      }
    );
  }

  async deleteDraft(req: Request, res: Response): Promise<void> {
    const { db } = await this.getDb(req);
    const draftId = Number(req.params.draftId);
    if (!draftId || isNaN(draftId)) {
      throw new BadRequestError("Valid Draft ID is required");
    }

    db.run(
      "DELETE FROM drafts WHERE id = ?",
      [draftId],
      function (this: { changes: number }, err: Error | null) {
        if (err) throw err;
        if (this.changes === 0) throw new NotFoundError("Draft");
        res.json({ success: true, message: "Entwurf gelöscht." });
      }
    );
  }
}