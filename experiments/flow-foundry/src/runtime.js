/**
 * Flow Foundry capability runner registry. Each runner is a narrow adapter
 * around an existing WASMtastic lab implementation or Flow Foundry's native
 * graph/input/approval/export capabilities.
 */
import { FLOW_RUNNERS } from './runners/flow.js';
import { PAPERSIGNAL_RUNNERS } from './runners/paper-signal.js';
import { AGENTFORGE_RUNNERS } from './runners/agentforge.js';
import { LOCALAUDIT_RUNNERS } from './runners/localaudit.js';
import { PIXELFOUNDRY_RUNNERS } from './runners/pixelfoundry.js';
import { TERRASCOPE_RUNNERS } from './runners/terrascope.js';

export const FLOW_CAPABILITY_RUNNERS = Object.freeze({
  ...FLOW_RUNNERS,
  ...PAPERSIGNAL_RUNNERS,
  ...AGENTFORGE_RUNNERS,
  ...LOCALAUDIT_RUNNERS,
  ...PIXELFOUNDRY_RUNNERS,
  ...TERRASCOPE_RUNNERS,
});

export function listRunnerCapabilities() {
  return Object.keys(FLOW_CAPABILITY_RUNNERS).sort();
}
