// Local-lab fault injection (Experiments 1, 5 and 6). Faults are files in LAB_FAULT_DIR, a bind-mounted
// folder; there is no network endpoint. Disabled unless LAB_FAULTS_ENABLED=true.
import { Context } from '@temporalio/activity';
import { existsSync, unlinkSync } from 'node:fs';
import { ApplicationFailure } from '@temporalio/common';
import { config } from './config.ts';
import { log } from './log.ts';

function activityType(): string | undefined {
  try { return Context.current().info.activityType; } catch { return undefined; }
}

/**
 * Experiment 1 fault: while `pause-activity-<ActivityType>` exists, hold the Activity before it sends
 * any MCP request. Nothing reaches the MCP server, so killing the Worker here has no external effect.
 */
export async function maybePauseBeforeMcp(): Promise<void> {
  if (!config.faultsEnabled) return;
  const type = activityType();
  if (!type) return;
  const f = `${config.faultDir}/pause-activity-${type}`;
  if (!existsSync(f)) return;
  log.warn({ event: 'fault.injected', fault: 'pause-activity', activityType: type }, 'pausing activity before MCP request');
  while (existsSync(f)) await new Promise((r) => setTimeout(r, 200));
  log.warn({ event: 'fault.cleared', fault: 'pause-activity', activityType: type }, 'resuming activity');
}

/**
 * Experiment 6 fault: if `fail-once-<ActivityType>` exists, delete it and fail this attempt with a
 * retryable error before any MCP request is sent. Used to open a gap between two attempts.
 */
export function maybeFailOnceBeforeMcp(): void {
  if (!config.faultsEnabled) return;
  const type = activityType();
  if (!type) return;
  const f = `${config.faultDir}/fail-once-${type}`;
  if (!existsSync(f)) return;
  unlinkSync(f);
  log.warn({ event: 'fault.injected', fault: 'fail-once', activityType: type }, 'failing this attempt before MCP request');
  throw ApplicationFailure.retryable('injected transient failure (fail-once fault)', 'Unavailable');
}
