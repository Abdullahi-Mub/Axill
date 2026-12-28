/** A problem the person can understand and act on. Shown as is. */
export class UserError extends Error {}

export function explain(error: unknown): string {
  if (error instanceof UserError) return error.message;
  console.error(error);
  return 'Something went wrong on this computer. The terminal has the details.';
}
