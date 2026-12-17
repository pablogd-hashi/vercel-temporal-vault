import type { ToolErrorCode } from '@dal/contracts';

/** An error whose code is safe to return to a caller. The message must contain no secret. */
export class LabError extends Error {
  constructor(public readonly code: ToolErrorCode, message: string, public readonly httpStatus = 400) {
    super(message);
    this.name = code;
  }
}
