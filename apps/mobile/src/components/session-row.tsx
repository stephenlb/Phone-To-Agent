import type { AgentInfo, SessionInfo } from '@phone-to-agent/protocol';
import { router } from 'expo-router';
import { openSession } from '../lib/store';
import { timeAgo, useNow } from '../lib/time';
import { AgentIcon } from './agent-icon';
import { Row } from './row';

export function SessionRow({ computerId, agents, session }: { computerId: string; agents: AgentInfo[]; session: SessionInfo }) {
  const now = useNow();
  const agent = agents.find((candidate) => candidate.id === session.agentId);
  if (!agent) return null;
  const when = session.state === 'open' ? 'Waiting for you' : timeAgo(session.updatedAt, now);
  return (
    <Row
      icon={<AgentIcon type={agent.type} name={agent.name} />}
      title={session.title}
      idleText={`${when} · ${session.folder}`}
      activeText={session.state === 'waiting' ? 'Asks something on the computer' : `Working · ${session.folder}`}
      activity={session.state === 'waiting' ? 'permission' : session.state === 'working' ? 'working' : 'idle'}
      onPress={() => router.push({ pathname: '/chat/[id]', params: { id: openSession(computerId, agent, session) } })}
    />
  );
}
