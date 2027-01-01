import { useEffect, useState } from 'react';
import type { SettingsSection } from '../../mobile/settingsSections';
import { themeShortNames, useAppearance } from '../../mobile/appearance';
import { usePepperNews } from '../../mobile/usePepperNews';
import { useChat } from '../../mobile/chatContext';
import { voiceTranscriptSettings } from '../../mobile/voiceTranscriptSettings';
import { cameraQualitySettings, mediaQualitySettings } from '../../mobile/mediaQualitySettings';
import { nodeConnectionLabel, relayDetail } from '../../mobile/useConnectionTitle';
import { useBrowserPreference } from '../../mobile/browserPreference';
import { useDebugMode } from '../../mobile/debugMode';
import { setNodeIndicator, useNodeIndicator } from '../../mobile/nodeIndicator';
import { notificationChoices, notificationLabels, notificationMode } from '../../mobile/settingsDetails';
import type { NotificationControl } from '../../mobile/model';

export type SettingsProps = {
  visible: boolean;
  section?: SettingsSection;
  onSection: (section: SettingsSection) => void;
  onProfile: () => void;
  onInvitations: () => void;
  onSaved: (id: string) => void;
};

export function useDesktopSettings(visible: boolean) {
  const chat = useChat();
  const channel = usePepperNews();
  const debug = useDebugMode();
  const browser = useBrowserPreference();
  const showRoute = useNodeIndicator();
  const [confirm, setConfirm] = useState(false);
  const [adminExpanded, setAdminExpanded] = useState(false);
  const { endPreview, mode, active } = useAppearance();
  // A covered Settings pane stays mounted to preserve its scroll position.
  useEffect(() => visible ? endPreview : undefined, [visible, endPreview]);
  const { refreshNodePath } = chat;
  useEffect(() => {
    if (visible) refreshNodePath?.();
  }, [visible, refreshNodePath]);
  const demo = chat.connection === 'demo';
  return {
    ...chat, channel, debug, browser, demo, confirm, setConfirm,
    appearanceSummary: mode === 'system' ? 'System' : themeShortNames[active],
    notificationSummary: chat.notifications && (chat.notifications.busy ? 'Updating…'
      : notificationLabels[notificationOptions(chat.notifications).mode]),
    routeSwitch: {
      title: 'Show node route',
      detail: 'Green for direct, amber for relay, gray when unknown or offline.',
      value: showRoute, onValueChange: setNodeIndicator,
    },
    adminExpanded, toggleAdmin: () => setAdminExpanded(open => !open),
    displayedNodeVersion: demo ? undefined : chat.nodeVersion || chat.nodeUpdates?.current,
    pinLayout: chat.setPinsAsRows && {
      detail: chat.canSyncPinLayout === false ? 'Saved on this device until your node is updated.' : undefined,
      value: !!chat.pinsAsRows, onValueChange: chat.setPinsAsRows,
    },
    transcripts: voiceTranscriptSettings(chat),
    media: mediaQualitySettings(chat),
    camera: cameraQualitySettings(chat),
    saved: chat.contacts.find(person => person.saved),
    nodeStatus: demo ? undefined : nodeConnectionLabel(chat.connection, chat.nodePath),
    relayNote: chat.relayed ? relayDetail : undefined,
    logoutLabel: demo ? 'Exit demo' : 'Log out…',
  };
}

export { notificationLabels };

export function notificationOptions(settings: NotificationControl) {
  const mode = notificationMode(settings);
  const unavailable = settings.issue === 'node' || settings.issue === 'build';
  const options = notificationChoices(settings, unavailable);
  const note = settings.issue === 'node' ? 'Notifications are unavailable on this node.'
    : settings.issue === 'build' ? 'Notifications are unavailable in this build.'
    : settings.issue === 'repair' ? 'Couldn’t reconnect notifications. We’ll retry when you return to the app.'
    : settings.issue === 'blocked' ? 'Allow Pepper in System Settings → Notifications.'
    : !settings.supported ? 'Message previews are currently unavailable.'
    : undefined;
  return { mode, options, note, unavailable };
}
