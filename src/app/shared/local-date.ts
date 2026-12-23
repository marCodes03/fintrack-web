/** YYYY-MM-DD in the user's own time zone. toISOString() gives the UTC day, which is yesterday before 8am in Manila. */
export function toLocalDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
