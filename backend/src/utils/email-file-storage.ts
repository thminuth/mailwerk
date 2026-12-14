/**
 * Controls whether incoming emails are additionally written to disk as
 * JSON/HTML snapshots. The database (emails.content / emails.html_content)
 * is always the canonical store; the files are a development/debug aid.
 *
 * Defaults:
 *   - development: enabled (preserves the existing debugging workflow)
 *   - production:  disabled (avoids duplicating content already in SQLite)
 *
 * Override explicitly with STORE_EMAIL_FILES=true|false.
 */
export function shouldStoreEmailFiles(): boolean {
  const configured = process.env.STORE_EMAIL_FILES?.trim().toLowerCase();

  if (configured === "true" || configured === "1" || configured === "yes" || configured === "on") {
    return true;
  }
  if (configured === "false" || configured === "0" || configured === "no" || configured === "off") {
    return false;
  }

  return process.env.NODE_ENV !== "production";
}
