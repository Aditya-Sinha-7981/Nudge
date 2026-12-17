export const MAX_HEADING = 200;
export const MAX_DESCRIPTION = 3000;
export const MAX_NAME = 50;

export type ValidationCode =
  | "heading_required"
  | "heading_too_long"
  | "description_too_long"
  | "name_required"
  | "name_too_long"
  | "due_date_invalid"
  | "due_date_past"
  | "reminder_past"
  | "time_invalid"
  | "repeat_needs_due_date"
  | "repeat_reminder_date"
  | "project_not_found"
  | "category_not_found";

/** Input the user can correct. Each interface words its own message for the code. */
export class ValidationError extends Error {
  constructor(readonly code: ValidationCode) {
    super(code);
    this.name = "ValidationError";
  }
}

/** Headings are shown in lists, so line breaks become spaces. */
export function cleanHeading(text: string): string {
  const heading = singleLine(text);
  if (!heading) throw new ValidationError("heading_required");
  if (heading.length > MAX_HEADING) throw new ValidationError("heading_too_long");
  return heading;
}

/** A blank description is stored as none. */
export function cleanDescription(text: string | null | undefined): string | null {
  const description = text?.trim() || null;
  if (description && description.length > MAX_DESCRIPTION) throw new ValidationError("description_too_long");
  return description;
}

export function cleanName(text: string): string {
  const name = singleLine(text);
  if (!name) throw new ValidationError("name_required");
  if (name.length > MAX_NAME) throw new ValidationError("name_too_long");
  return name;
}

function singleLine(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}
