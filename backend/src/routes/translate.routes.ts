import express, { Request, Response } from "express";
import { asyncHandler } from "../utils/async-handler";
import { BadRequestError } from "../utils/errors";
import { TranslationService } from "../services/translation.service";

const router = express.Router();
const translationService = new TranslationService();

router.post(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { text, targetLanguages } = req.body ?? {};

    if (typeof text !== "string" || !text.trim()) {
      throw new BadRequestError("Text is required");
    }
    if (!Array.isArray(targetLanguages) || targetLanguages.length === 0) {
      throw new BadRequestError("targetLanguages must be a non-empty array");
    }

    const translations = await translationService.translate(text, targetLanguages);
    res.json({ success: true, translations });
  }),
);

export default router;
