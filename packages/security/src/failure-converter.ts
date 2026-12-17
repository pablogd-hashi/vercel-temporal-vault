// Failure messages and stack traces are not payloads, so by default a payload codec does not encrypt
// them. With encodeCommonAttributes they move into an encoded payload and the codec encrypts them too
// (Phase 6). Loaded by path in the Workflow sandbox, so it may import only @temporalio/common.
import { DefaultFailureConverter } from '@temporalio/common';

export const failureConverter = new DefaultFailureConverter({ encodeCommonAttributes: true });
