import type { NodeUpdates } from '../../mobile/nodeUpdates';

// The offer goes away when installation starts. Keep a route back to the
// progress sheet without treating routine background checks as new offers.
export function desktopNodeUpdate(node?: NodeUpdates) {
  const updating = !!node?.installing || !!node?.ordering;
  return {
    updating,
    hint: node && updating ? node.summary : node?.available ? 'Node ' + node.available + ' available' : '',
    dismiss: node?.canBackground ? 'Hide' : node?.working ? 'Close' : 'Done',
  };
}

// Show progress for a combined update too. Dismissing this sheet never
// cancels the request. Leave failures visible and clear it before handoff.
export function showOrderedNodeUpdate(node: NodeUpdates, resume: () => void) {
  if (node.available && !node.disabled) node.show();
  node.orderClient(() => {
    node.close();
    resume();
  });
}
