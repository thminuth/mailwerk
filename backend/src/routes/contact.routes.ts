import express, { Request, Response } from "express";
import { asyncHandler } from "../utils/async-handler";
import { BadRequestError, NotFoundError } from "../utils/errors";
import { contactService } from "../services/contact.service";

const router = express.Router();

// GET /api/contacts?q=...&limit=...
router.get("/", asyncHandler(async (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : 200;
  const contacts = await contactService.listContacts(q, limit);
  res.json({ success: true, count: contacts.length, contacts });
}));

// POST /api/contacts
router.post("/", asyncHandler(async (req: Request, res: Response) => {
  const { email, name } = req.body || {};
  const contact = await contactService.createContact(email, name);
  res.status(201).json({ success: true, contact });
}));

// PUT /api/contacts/:id
router.put("/:id", asyncHandler(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    throw new BadRequestError("Ungültige Kontakt-ID.");
  }
  const { email, name } = req.body || {};
  const contact = await contactService.updateContact(id, email, name);
  res.json({ success: true, contact });
}));

// DELETE /api/contacts/:id
router.delete("/:id", asyncHandler(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    throw new BadRequestError("Ungültige Kontakt-ID.");
  }
  const deleted = await contactService.deleteContact(id);
  if (!deleted) {
    throw new NotFoundError("Kontakt");
  }
  res.json({ success: true, message: "Kontakt gelöscht." });
}));

// POST /api/contacts/backfill
router.post("/backfill", asyncHandler(async (_req: Request, res: Response) => {
  const result = await contactService.backfillFromExistingDatabases(true);
  res.json({ success: true, ...result });
}));

export default router;
