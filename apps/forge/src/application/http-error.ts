/** HTTP failure from Jira. 4xx is a definite rejection; 5xx and network errors are not. */
export class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message && message.length > 0 ? message : `HTTP ${status}`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

export function httpStatusOf(error: unknown): number | undefined {
  if (error instanceof HttpStatusError) return error.status;
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number' && Number.isFinite(status)) return status;
  }
  return undefined;
}
