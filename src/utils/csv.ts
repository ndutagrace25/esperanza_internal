/** One CSV cell, quoted when needed. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let text = String(value);
  // Text starting like a formula would be run by Excel when the file is opened
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
