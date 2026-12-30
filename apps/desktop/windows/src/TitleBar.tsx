import { showAlert } from '../../../mobile/showAlert';
import { ArrowUpCircle, LoaderCircle, RotateCw, Server } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type NodeUpdates, useUpdateWindow } from '../../../mobile/nodeUpdates';
import { desktopNodeUpdate, showOrderedNodeUpdate } from '../../shared/nodeUpdate';
import { Dialog } from './Dialog';
import { isLinux } from './platform';
import { Mark } from './Avatar';
import { NodeRoute } from './NodeRoute';
import { applyUpdate, setNodeUpdateGate, useAppUpdate } from './updates';

function NodeSheet({ node }: { node: NodeUpdates }) {
  const schedule = useUpdateWindow(node);
  return <Dialog dismiss={node.close} aria-label="Node updates" className="win-node-updates">
    <div className="win-form">
      <div className="win-node-status" aria-live="polite" aria-atomic="true">
        {node.working && <LoaderCircle className="win-update-spinner" size={18} aria-hidden />}
        <p>Pepper Node {node.current}{node.step ? ' · Step ' + node.step + ' of 3' : ''}</p>
        <h2>{node.summary}</h2>
        {node.detail && <p>{node.detail}</p>}
      </div>
      {node.error && <p role="alert">{node.error}</p>}
      {node.available && !node.installing && <button className="win-action primary" disabled={node.disabled} onClick={node.install}>Update</button>}
      {!node.unsupported && <>
        {node.canConfigure && <label className="win-setting-row">Automatic updates
          <input type="checkbox" role="switch" checked={node.automatic} disabled={node.disabled}
            onChange={e => schedule.toggle(e.target.checked)} />
        </label>}
        {node.canConfigure && node.automatic && <>
          <p>Daily window · Local time</p>
          <div className="win-buttons" style={{ flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center' }}>
            <button className="win-action" disabled={node.disabled} onClick={schedule.earlier}>Earlier</button>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{schedule.value}</span>
            <button className="win-action" disabled={node.disabled} onClick={schedule.later}>Later</button>
          </div>
          {schedule.changed && <button className="win-action" disabled={node.disabled} onClick={schedule.apply}>Save time</button>}
        </>}
        <button className="win-action" disabled={node.disabled} onClick={node.check}>{node.checkLabel}</button>
      </>}
      <button className="win-action" data-initial-focus="true" onClick={node.close}>{desktopNodeUpdate(node).dismiss}</button>
    </div>
  </Dialog>;
}

function install(version: string) {
  void applyUpdate(version).catch(() => showAlert('Couldn’t start the update', 'Please try again.'));
}

export function TitleBar({ node }: { node?: NodeUpdates }) {
  const app = useAppUpdate();
  const { updating, hint: nodeHint } = desktopNodeUpdate(node);
  const ordering = !!node?.ordering;
  const error = node?.orderError;
  const [confirmed, confirm] = useState<string>();
  const deferred = useRef(false);
  const installing = app?.phase === 'installing';
  const ready = app?.phase === 'ready';
  const info = node?.available;
  const Icon = updating || installing ? LoaderCircle : ready ? RotateCw : app ? ArrowUpCircle : Server;
  const label = updating ? 'Updating node…' : installing ? 'Updating…' : !app ? 'Node update' : 'Update';
  const hint = updating ? nodeHint + ' Show node update progress' : installing ? 'Updating Pepper' :
    app && info && !error ? 'Update the node, then update and restart Pepper' :
    app ? `Update to Pepper ${app.version} and restart` : nodeHint;

  // Match the native installer's blur policy even while the node is restarting.
  useLayoutEffect(() => {
    if (!ordering && !error) return;
    const defer = () => { deferred.current = true; };
    setNodeUpdateGate(ordering ? 'waiting' : 'failed');
    window.addEventListener('blur', defer);
    return () => {
      window.removeEventListener('blur', defer);
      setNodeUpdateGate(null);
    };
  }, [ordering, error]);

  // Recheck the live offer and focus after the shared coordinator releases its hold.
  useEffect(() => {
    if (!confirmed || ordering) return;
    confirm(undefined);
    if (node && !error && !deferred.current && app?.version === confirmed && !installing &&
        document.hasFocus() && !document.querySelector('dialog[open]')) install(confirmed);
  }, [confirmed, ordering, node, error, app, installing]);

  useEffect(() => {
    if (error) showAlert('Node update', error);
  }, [error]);

  function update() {
    if (updating || !app) return node?.show();
    if (!node?.available || error) return install(app.version);
    deferred.current = false;
    showOrderedNodeUpdate(node, () => confirm(app.version));
  }

  return <>
    <header className="win-titlebar" data-linux={isLinux || undefined}>
      <Mark size={16} />Pepper<NodeRoute />
      {(app || info || updating) && <button className="win-update" title={hint} aria-label={hint}
        disabled={installing} onClick={update}>
        <Icon size={14} aria-hidden className={(updating || installing) && !node?.visible ? 'win-update-spinner' : undefined} />
        <span>{label}</span>
      </button>}
    </header>
    {node?.visible && <NodeSheet node={node} />}
  </>;
}
