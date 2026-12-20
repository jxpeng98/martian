// Notion can return the same UUID with or without dashes. Preserve opaque
// client IDs verbatim, including their case.
export function blockIdKey(id: string): string {
  if (typeof id !== 'string' || !id.trim()) return '';
  return /^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(id)
    ? id.replace(/-/g, '').toLowerCase()
    : id;
}
