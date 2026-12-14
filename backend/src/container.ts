import { EmailStorage } from "./controllers/email-storage";
import { EmailImap } from "./controllers/email-imap";
import { EmailDownloaderController } from "./controllers/email-downloader.controller";
import { EmailSenderController } from "./controllers/email-sender.controller";
import { DraftController } from "./controllers/draft.controller";
import { EmailAiController } from "./controllers/email-ai.controller";

const emailStorage = new EmailStorage();
const emailImap = new EmailImap();

const emailDownloaderController = new EmailDownloaderController(emailImap, emailStorage);
const emailSenderController = new EmailSenderController(emailStorage, emailImap);
const draftController = new DraftController();
const emailAiController = new EmailAiController(emailStorage);

export {
  emailStorage,
  emailImap,
  emailDownloaderController,
  emailSenderController,
  draftController,
  emailAiController,
};
