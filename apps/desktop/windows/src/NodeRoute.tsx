import { useContext } from 'react';
import { ChatContext } from '../../../mobile/chatContext';
import { nodeIndicatorState, useNodeIndicator } from '../../../mobile/nodeIndicator';

export function NodeRoute() {
  const chat = useContext(ChatContext);
  const route = useNodeIndicator() && chat ? nodeIndicatorState(chat.connection, chat.nodePath) : undefined;
  if (!route) return null;
  return <span role="img" aria-label={route.label} className="win-node-route" data-kind={route.kind}
    style={{ color: route.color }} />;
}
