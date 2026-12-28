import { randomUUID } from 'expo-crypto';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { localTime } from './localClock';
import type { NodeRole } from './adminSignIn';
import type { ChatsProps, Device } from './model';
import { manageNode } from './nodeApi';

type Phase = 'idle' | 'checking' | 'preparing' | 'restarting' | 'updated' | 'rolledBack' | 'failed' | 'unsupported';
export type NodeUpdateStatus = {
  current: string; available?: string | null; automatic: boolean; hour: number;
  phase: Phase; detail?: string | null; requestId?: string | null;
};
export type NodeUpdateRequest = { action: 'check' | 'status' }
  | { action: 'configure'; automatic: boolean; hour: number }
  | { action: 'install'; version: string; requestId: string };

const phases: Record<Phase, string> = {
  idle: 'You’re up to date', checking: 'Checking for updates…', preparing: 'Preparing update…',
  restarting: 'Restarting node…', updated: 'Update installed', rolledBack: 'Previous version restored',
  failed: 'Update failed', unsupported: 'Container update required',
};

const stages = {
  ...phases, saving: 'Saving…', requesting: 'Starting update…',
  verifying: 'Verifying update…', reconnecting: 'Reconnecting…',
};

function progress(status: NodeUpdateStatus, online: boolean, pending: NodeUpdateRequest['action'] | undefined,
  awaitingConfirmation: boolean, error: string) {
  const { phase, detail } = status;
  // The launcher publishes both release checks and the trial's health checks
  // as "checking". Only the trial has a detail. A request ID survives later checks.
  const verifying = phase === 'checking' && !!detail;
  const canBackground = phase === 'preparing' || phase === 'restarting' || verifying;
  const installing = pending === 'install' || canBackground || awaitingConfirmation;
  // Preserve the last confirmed step through a brief disconnect. These
  // are milestones, not an estimate of time or bytes remaining.
  const step = phase === 'preparing' ? 1 : phase === 'restarting' ? 2 : verifying ? 3 : undefined;
  const working = installing || !!pending || (online && phase === 'checking');
  const stage = !online ? 'reconnecting' : pending === 'configure' ? 'saving' :
    pending === 'install' ? 'requesting' : pending === 'check' ? 'checking' :
    verifying ? 'verifying' : awaitingConfirmation ? 'reconnecting' : phase;
  const available = phase === 'unsupported' || canBackground ? null : status.available;
  const summary = stage === 'idle' && available ? 'Version ' + available + ' available' : stages[stage];
  const leave = 'You can close this or switch apps.';
  function guidance() {
    switch (stage) {
      case 'requesting': return 'Keep Pepper open until your node responds.';
      case 'preparing': return 'The update runs on your node. ' + leave;
      case 'restarting': return 'Messaging may pause briefly. ' + leave;
      case 'verifying': return 'Health checks take about a minute. ' + leave;
      case 'reconnecting': return canBackground ? 'Your node is handling the update. ' + leave :
        installing ? 'Waiting for your node to confirm the update.' : 'Waiting for a connection to your node.';
      case 'unsupported': return detail || 'Update the Docker image to enable in-app updates.';
      case 'failed':
      case 'rolledBack': return detail || '';
      case 'idle': return available && !error ? 'Everyone on this node will reconnect briefly.' : '';
      default: return '';
    }
  }
  return {
    stage, step, summary, available, working, installing, canBackground, detail: guidance(),
    checkLabel: error || phase === 'failed' || phase === 'rolledBack' ? 'Check again' : 'Check for updates',
  } as const;
}

function valid(value?: NodeUpdateStatus): value is NodeUpdateStatus {
  return !!value && Object.hasOwn(phases, value.phase) && typeof value.current === 'string' &&
    (value.available == null || typeof value.available === 'string') &&
    (value.detail == null || typeof value.detail === 'string') &&
    typeof value.automatic === 'boolean' && Number.isInteger(value.hour) && value.hour >= 0 && value.hour < 24;
}

// The node stores one daily UTC window. Render both ends on the device clock.
export function updateWindow(hour: number) {
  const start = new Date();
  start.setUTCHours(hour, 0, 0, 0);
  if (start.getTime() + 7200000 < Date.now()) start.setUTCDate(start.getUTCDate() + 1);
  return localTime(start.getTime()) + ' – ' + localTime(start.getTime() + 7200000);
}

export function useUpdateWindow(updates: NodeUpdates) {
  const [draft, setDraft] = useState<number>();
  const hour = draft ?? updates.hour;
  return {
    value: updateWindow(hour), changed: hour !== updates.hour,
    earlier: () => setDraft((hour + 23) % 24),
    later: () => setDraft((hour + 1) % 24),
    apply() { updates.configure(true, hour); setDraft(undefined); },
    toggle(on: boolean) { updates.configure(on, updates.hour); setDraft(undefined); },
  };
}

export type NodeUpdates = NonNullable<ReturnType<typeof useNodeUpdates>['controls']>;

type Install = { version: string; requestId: string };
type Order = { device: Device; version: string } & (
  | { requestId: string; deadline: number; resume: () => void }
  | { error: string }
);
const unconfirmed = 'Couldn’t confirm the node update. You can still update Pepper.';
const reconnectGrace = 45_000;
const handoffLimit = 4 * 60_000;

export function useNodeUpdates(device: Device, connection: ChatsProps['connection'], reconnect: () => void) {
  const [access, setAccess] = useState<{ device: Device; role?: NodeRole }>();
  const currentRole = useRef<NodeRole | undefined>(undefined);
  const role = access?.device === device ? access.role : undefined;
  const [snapshot, setSnapshot] = useState<{ device: Device; status: NodeUpdateStatus }>();
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState<NodeUpdateRequest['action']>();
  const [error, setError] = useState('');
  const revision = useRef(0);
  const install = useRef<Install | undefined>(undefined);
  const [order, setOrder] = useState<Order>();
  // Never carry a pending restart into another session or a later app launch.
  useLayoutEffect(() => {
    const epoch = revision;
    return () => {
      epoch.current += epoch.current % 2 ? 1 : 2;
      currentRole.current = undefined;
      install.current = undefined;
    };
  }, [device]);
  const receive = useCallback((epoch: number, value?: NodeUpdateStatus, nextRole?: NodeRole) => {
    // Mailbox pages arrive serially. A change of authority takes precedence
    // over a concurrent POST and invalidates its response and restart callback.
    if (currentRole.current !== nextRole) {
      currentRole.current = nextRole;
      setAccess({ device, role: nextRole });
      revision.current += revision.current % 2 ? 1 : 2;
      setPending(undefined);
      setVisible(false);
      setError('');
      install.current = undefined;
      setOrder(undefined);
    } else if (revision.current !== epoch || epoch % 2) return;
    // Nodes predating roles only send update status to the owner.
    if ((nextRole !== undefined && nextRole !== 'owner' && nextRole !== 'admin') || !valid(value)) {
      setSnapshot(undefined);
      setVisible(false);
      setError('');
      install.current = undefined;
      setOrder(undefined);
      return;
    }
    setSnapshot(old => old?.device === device && JSON.stringify(old.status) === JSON.stringify(value)
      ? old : { device, status: value });
    if (install.current && value.requestId === install.current.requestId) {
      // Installation may interrupt the POST before its reply reaches this device.
      setError('');
      install.current = undefined;
    }
  }, [device]);

  const status = snapshot?.device === device && connection !== 'revoked' ? snapshot.status : undefined;
  if (snapshot && !status) {
    setSnapshot(undefined);
    setPending(undefined);
    setVisible(false);
    setError('');
  }
  const online = connection === 'online';
  const ordering = !!order && 'resume' in order;
  const orderError = order && 'error' in order ? order.error : undefined;
  if (order && (!status || order.device !== device ||
    (orderError && ((status.phase === 'updated' && status.current === order.version) ||
      (status.available && status.available !== order.version))))) {
    setOrder(undefined);
  }

  useLayoutEffect(() => {
    if (!status || !order || !('resume' in order)) return;
    const matches = status.requestId === order.requestId;
    // During probation the trial already reports the target version, but
    // can still roll back. Only the launcher's committed result is final.
    const committed = online && matches && status.current === order.version && status.phase === 'updated';
    const failed = matches && (status.phase === 'failed' || status.phase === 'rolledBack');
    const remaining = Math.max(0, order.deadline - Date.now());
    const wait = online && matches ? remaining : Math.min(remaining, reconnectGrace);
    const fallback = status.phase === 'rolledBack'
      ? 'The node restored its previous version. You can still update Pepper.'
      : failed ? 'The node update failed. You can still update Pepper.' : unconfirmed;
    // Deliver on the next turn so a new snapshot or unmount can cancel it.
    const timeout = setTimeout(() => {
      if (committed && Date.now() < order.deadline) {
        setOrder(undefined);
        order.resume();
      } else {
        setOrder({ device, version: order.version, error: fallback });
      }
    }, committed || failed || status.phase === 'unsupported' ? 0 : wait);
    return () => clearTimeout(timeout);
  }, [device, online, order, status]);

  // A hint only nudges the launcher. Sync owns the result, so an old POST
  // can never overwrite a newer install, failure or another session's state.
  const canCheckForRelease = online && !pending && !order && !error &&
    (status?.phase === 'idle' || status?.phase === 'updated');
  const hint = useRef<{ status: NodeUpdateStatus; epoch: number; checking: boolean } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!canCheckForRelease || !status) return;
    hint.current = { status, epoch: revision.current, checking: false };
    return () => { hint.current = undefined; };
  }, [canCheckForRelease, status]);

  if (!status) return { revision, receive, role, controls: undefined };
  const canConfigure = role === undefined || role === 'owner';
  const { phase, current, automatic, hour } = status;
  const unsupported = phase === 'unsupported';
  const view = progress(status, online, pending, ordering && !!error && phase === 'idle', error);
  const disabled = !online || view.working || ordering;
  const { available } = view;

  async function checkInBackground() {
    const active = hint.current;
    if (!canCheckForRelease || !active || active.status !== status || active.checking ||
      active.epoch !== revision.current || revision.current % 2) return;
    active.checking = true;
    try {
      await manageNode(device, { action: 'check' });
    } catch {
      // The scheduled node check and manual retry remain available.
    } finally {
      active.checking = false;
    }
  }

  async function perform(command: NodeUpdateRequest) {
    if (disabled || revision.current % 2 || currentRole.current !== role) return;
    const epoch = ++revision.current;
    setPending(command.action);
    setError('');
    try {
      const next = await manageNode(device, command);
      if (epoch !== revision.current) return;
      if (!valid(next)) throw new Error('Invalid update status');
      setSnapshot({ device, status: next });
      if (command.action === 'install') {
        install.current = undefined;
        // A release check can win the race with Install. The launcher then
        // returns its current status without starting or queuing our install.
        if (next.phase === 'checking' && !next.detail && next.requestId !== command.requestId) {
          setError('The update didn’t start. Try again after the check.');
          setOrder(previous => previous && 'requestId' in previous && previous.requestId === command.requestId
            ? { device, version: command.version, error: unconfirmed } : previous);
        }
      }
    } catch {
      if (epoch !== revision.current) return;
      setError(command.action === 'install' ? 'Couldn’t confirm the update. Check again when connected.'
        : 'Couldn’t reach the node. Please try again.');
    } finally {
      if (epoch === revision.current) {
        revision.current++;
        setPending(undefined);
        reconnect();
      }
    }
  }

  function start(onSuccess?: () => void) {
    if (!available || ordering || revision.current % 2) return;
    if (disabled) {
      if (onSuccess) setOrder({ device, version: available, error: unconfirmed });
      return;
    }
    if (install.current?.version !== available) install.current = { version: available, requestId: randomUUID() };
    // This deadline limits only the automatic handoff, never the node's work.
    setOrder(onSuccess ? { device, ...install.current, resume: onSuccess, deadline: Date.now() + handoffLimit } : undefined);
    void perform({ action: 'install', ...install.current });
  }

  return { revision, receive, role, controls: {
    canConfigure,
    ...view, current, automatic, hour, disabled, unsupported, visible, error,
    ordering, orderError, canCheckForRelease, checkInBackground,
    orderClient(onSuccess: () => void) { start(onSuccess); },
    show() { setVisible(true); },
    close() { setVisible(false); },
    check() { void perform({ action: 'check' }); },
    configure(enabled: boolean, start: number) {
      if (canConfigure && !unsupported) void perform({ action: 'configure', automatic: enabled, hour: start });
    },
    install() { start(); },
  } };
}
