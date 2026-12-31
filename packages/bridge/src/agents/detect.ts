/** Adds agents that are installed on this computer, unless the user removed them. */
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Store } from '../store.ts';
import { findOnWindows, isWindows } from '../windows.ts';
import { type AgentConfig, agentNames, type AgentType } from './index.ts';

export function isInstalled(command: string): boolean {
  if (isWindows) return findOnWindows(command) !== undefined;
  return (process.env.PATH ?? '').split(delimiter).some((dir) => {
    try {
      accessSync(join(dir || '.', command), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

export function findAgents(store: Store): void {
  const config = store.readConfig();
  const known = new Set([...config.agents.map((agent) => agent.type), ...(config.removed ?? []), 'custom']);
  if (isWindows) known.add('freebuff'); // needs tmux
  const types = (Object.keys(agentNames) as AgentType[]).filter((type) => !known.has(type) && isInstalled(type));
  if (types.length === 0) return;
  const added = types.map((type): AgentConfig => ({ id: type, name: agentNames[type], type, cwd: homedir() }));
  store.writeConfig({ ...config, agents: [...config.agents, ...added] });
}
