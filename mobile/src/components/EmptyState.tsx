import type { ReactNode } from 'react';
import { useIdentity } from '../lib/identity';
import { Avatar } from './Avatar';

export function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  const identity = useIdentity();
  return <div className="empty-state"><div className="empty-mark"><Avatar src={identity.aiAvatar} size="large" /></div><h2>{title}</h2><div className="empty-description">{children}</div>{action && <div className="empty-action">{action}</div>}</div>;
}
