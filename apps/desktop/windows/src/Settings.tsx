import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import {
  Bell, Bookmark, Check, ChevronRight, Clock, Copy, ExternalLink, Forward, Info, Link, LogOut, Mic,
  ArrowDownCircle, Image, Images, Megaphone, Palette, Server, LockKeyhole, MessagesSquare, Activity, Network, Route, UserRoundPlus, Video,
} from 'lucide-react';
import { colorsById, themeIds, themeNames, themeShortNames, useAppearance, type ThemeId } from '../../../mobile/appearance';
import { useChat } from '../../../mobile/chatContext';
import { setDebugMode } from '../../../mobile/debugMode';
import { newsDetail, newsTitle } from '../../shared/news';
import { hideSenderHint, hideSenderLabel } from '../../../mobile/forwarding';
import type { MediaQualitySettings } from '../../../mobile/mediaQualitySettings';
import { notificationDetails, pinLayoutLabels, sampleMessages } from '../../../mobile/settingsDetails';
import { settingsTitles, type SettingsSection } from '../../../mobile/settingsSections';
import { setShowTimestamps, useShowTimestamps } from '../../../mobile/showTimestamps';
import { AccountInvitation } from '../../shared/InvitationActions';
import { notificationLabels, notificationOptions, useDesktopSettings, type SettingsProps } from '../../shared/settings';
import { isLinux } from './platform';
import { Avatar } from './Avatar';
import { shareText } from './shareSelection';
import { ContactInvitations } from '../../shared/ContactInvitations';
import { openExternal } from './shell';
import { checkForUpdates, getVersion } from './updates';
import { useAction } from './useAction';
import './preferences.css';

function ThemeSample({ id }: { id: ThemeId }) {
  const c = colorsById[id];
  return <span aria-hidden className="win-theme-chat" style={{ background: c.background }}>
    <span>
      <i className="win-theme-dot" style={{ background: c.avatarSky }} />
      <span className="win-theme-received" style={{ background: c.surface, color: c.text }}><i /></span>
    </span>
    <span className="win-theme-sent" style={{ background: c.outgoing, color: c.onOutgoing }}><i /><i /></span>
    <span>
      <span className="win-theme-field" style={{ background: c.panel, borderColor: c.line }} />
      <i className="win-theme-dot" style={{ background: c.primary }} />
    </span>
  </span>;
}

function PinDiagram({ rows }: { rows: boolean }) {
  const colors = ['var(--avatarSky)', 'var(--avatarPeach)', 'var(--avatarViolet)'];
  return <svg viewBox="0 0 116 76" aria-hidden>
    {!rows && colors.map((color, index) =>
      <circle key={color} cx={23 + index * 35} cy={16} r={12} fill={color} />)}
    {(rows ? [14, 38, 62] : [42, 64]).map((y, index) => <g key={y}>
      <circle cx={15} cy={y} r={9} fill={colors[rows ? index : index + 1]} />
      <path d={'M32 ' + (y - 4) + 'h35'} stroke="var(--muted)" opacity=".65" strokeWidth={4} strokeLinecap="round" />
      <path d={'M32 ' + (y + 4) + 'h' + (index === 1 ? 50 : 74)} stroke="var(--muted)" opacity=".3" strokeWidth={4} strokeLinecap="round" />
    </g>)}
  </svg>;
}

function Appearance() {
  const { mode, active, light, dark, choose, setMode } = useAppearance();
  const showTimestamps = useShowTimestamps();
  return <>
    <div className="win-conversation-sample" role="img"
      aria-label={showTimestamps ? 'Conversation preview with timestamps' : 'Conversation preview without timestamps'}>
      {sampleMessages.map(({ text, time }) => <div key={time}>
        {text}{showTimestamps && <span className="chat-timestamp">{time}</span>}
      </div>)}
    </div>
    <div className="win-card">
      <label className="win-setting-row win-setting-timestamps">
        <Clock />Show timestamps
        <input type="checkbox" role="switch" data-testid="show-timestamps" checked={showTimestamps}
          onChange={e => setShowTimestamps(e.target.checked)} />
      </label>
    </div>
    <div className="win-themes" data-testid="open-themes">
      <div className="win-segments" role="group" aria-label="Appearance mode">
        {(['system', 'light', 'dark'] as const).map(value =>
          <button key={value} data-testid={'appearance-' + value} aria-pressed={mode === value} onClick={() => setMode(value)}>
            {{ system: 'System', light: 'Light', dark: 'Dark' }[value]}</button>)}
      </div>
      {(['light', 'dark'] as const).map(scheme => <section key={scheme} aria-labelledby={'themes-' + scheme}>
        <h3 id={'themes-' + scheme}>{scheme === 'light' ? 'Light' : 'Dark'}</h3>
        <div className="win-palettes">
          {themeIds[scheme].map(id => {
            const selected = mode === 'system' ? id === light || id === dark : id === active;
            return <button key={id} data-testid={'theme-' + id} aria-pressed={selected}
              aria-label={themeNames[id]} title={themeNames[id]} onClick={() => choose(id)}>
              <span className="win-theme-frame">
                <ThemeSample id={id} />
                {selected && <Check aria-hidden size={16} />}
              </span>
              {themeShortNames[id]}
            </button>;
          })}
        </div>
      </section>)}
    </div>
  </>;
}

function MediaQualityPicker({ settings }: { settings: MediaQualitySettings }) {
  return <div className="win-media-quality">
    {settings.groups.map(({ kind, title, choices }) =>
      <section key={kind}>
        <h3>{kind === 'photo' ? <Image /> : <Video />}{title}</h3>
        <div className="win-segments" role="radiogroup" aria-label={title}>
          {choices.map(({ id, label, detail, selected, choose }) =>
            <label key={id} title={detail}>
              <input type="radio" name={kind + '-quality'} data-testid={kind + '-quality-' + id}
                checked={selected} aria-disabled={settings.busy} onChange={choose} />
              {label}<small>{detail}</small>
            </label>)}
        </div>
        {kind === 'photo' && <p>Photo size is measured along the long edge.</p>}
      </section>)}
    <p role={settings.failed ? 'alert' : undefined}>{settings.scope} {settings.hint}</p>
  </div>;
}

function Notifications() {
  const { notifications: settings } = useChat();
  if (!settings) return null;
  const { mode, note, options } = notificationOptions(settings);
  return <section className="win-alert-settings">
    <h2>Message notifications</h2>
    {settings.supported ? <>
      <div className="win-card" role="radiogroup" aria-label="Message notifications" aria-busy={settings.busy}>
        {options.map(choice =>
          <label key={choice} className="win-setting-row win-radio-row">
            <input type="radio" name="notifications" data-testid={'notification-' + choice} value={choice} disabled={settings.busy}
              checked={choice === mode} onChange={() => settings.change(choice)}
              onClick={() => { if (settings.offer && choice === mode) settings.change(choice); }} />
            <span className="win-setting-detail">{notificationLabels[choice]}<small>{notificationDetails[choice]}</small></span>
            <Check aria-hidden />
          </label>)}
      </div>
      {settings.issue && <p role="alert">{settings.issue === 'blocked'
        ? isLinux ? 'Check notification settings for Pepper on your desktop.' : 'Check notifications for Pepper in Windows Settings.'
        : note}</p>}
      {isLinux ? <p>Minimize Pepper to keep receiving messages and call alerts. Your desktop controls notification sounds. Closing the window quits Pepper.</p>
        : <p>These settings also control call alerts when Pepper is in the background. For sound, allow notifications to play a sound for Pepper in Windows Settings.</p>}
    </> : <p>Notifications are unavailable on this computer.</p>}
  </section>;
}

const supportEmail = 'support@friendlyventures.org';

function PrivacySupport() {
  const [version, setVersion] = useState('');
  useEffect(() => { void getVersion().then(setVersion, () => {}); }, []);
  const { deleteMessage } = useChat();
  const { working, perform, feedback } = useAction();
  function openPage(path: string) {
    void perform(async () => {
      await openExternal('https://peppermessenger.com/' + path);
      return '';
    }, 'Couldn’t open your browser. Try again or email support.');
  }
  return <details className="win-support">
    <summary className="win-setting-row" data-testid="settings-support">
      <Info />Updates, privacy &amp; support<span>{version}</span><ChevronRight />
    </summary>
    <div className="win-form">
      {isLinux ? <>
        <p>Use your package manager to update Pepper. For AppImage, download the latest version.</p>
        <button className="win-action" disabled={working} onClick={() => openPage('get/linux')}>
          Linux downloads<ExternalLink size={14} />
        </button>
      </> : <button className="win-action" disabled={working}
        onClick={() => perform(async () => { await checkForUpdates(); return ''; }, 'Couldn’t check for updates.')}>
        Check for updates</button>}
      <p>Only join a server you trust. Server operators can read the messages they store.
        Conversations aren’t end-to-end encrypted.</p>
      <p>Searching with @gif sends your query through Pepper to Tenor,
        a third-party GIF catalog.</p>
      <button className="win-action" disabled={working} onClick={() => openPage('privacy.html')}>
        Privacy policy<ExternalLink size={14} />
      </button>
      <h2>Report a problem</h2>
      <p>Don’t harass others or share illegal content. {deleteMessage && <>Right-click a message
        and choose <strong>Delete message</strong> to review your options before deleting it.</>}</p>
      <p>For help, privacy requests or reports, email a brief description and when it happened.
        Leave out private messages, sign-in codes and invitations.</p>
      <button className="win-action" disabled={working} title="Copy support email"
        aria-label={'Copy support email ' + supportEmail} onClick={() => perform(async () => {
          await navigator.clipboard.writeText(supportEmail);
          return 'Support address copied.';
        }, 'Couldn’t copy the address.')}>
        <Copy size={15} />{supportEmail}
      </button>
      {feedback}
      <button className="win-action" disabled={working} onClick={() => openPage('support.html#report')}>
        Reporting and community rules<ExternalLink size={14} />
      </button>
    </div>
  </details>;
}

function InvitationSection({ children }: { children: React.ReactNode }) {
  return <section className="win-card">{children}</section>;
}

export function InvitationSettings() {
  return <div className="win-center win-settings win-account-pane" role="region" aria-label="Invitations">
    <div className="win-form win-invitations">
      <ContactInvitations active share={shareText} copy={pin => navigator.clipboard.writeText(pin)}
        Section={InvitationSection}
        title={text => <h2>{text}</h2>}
        note={(text, error) => <p role={error ? 'alert' : undefined}>{text}</p>}
        code={pin => <code>{pin}</code>}
        Button={InvitationButton} />
    </div>
  </div>;
}

function InvitationButton({ label, onPress, disabled, primary, danger }: {
  label: string; onPress: () => void; disabled: boolean; primary?: boolean; danger?: boolean;
}) {
  return <button className={'win-action' + (primary ? ' primary' : danger ? ' danger' : '')}
    disabled={disabled} onClick={onPress}>{label}</button>;
}

type PaneProps = SettingsProps & { ref?: Ref<() => boolean> };

// Keep the index mounted behind every detail so Back restores scroll and
// focus. Each visit to a section gets fresh confirmation and action state.
export function Settings({ section, ...props }: PaneProps) {
  return <>
    <Preferences {...props} visible={props.visible && !section} />
    {section && <Preferences {...props} key={section} section={section} />}
  </>;
}

function Preferences({ visible, section, onSection, onProfile, onSaved, onInvitations, ref }: PaneProps) {
  const { account, saved, requests, endSession, people, hideSenderByDefault, setHideSenderByDefault,
    pinLayout, media, camera, appearanceSummary, notificationSummary, channel, browser, transcripts,
    webAdmin, adminExpanded, toggleAdmin,
    nodeUpdates, displayedNodeVersion, canSyncForwarding, routeSwitch, debug, demo, confirm, setConfirm, logoutLabel, nodeStatus, relayNote } = useDesktopSettings(visible);
  const { working, perform, feedback } = useAction();
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const logout = () => perform(async () => { await endSession('logout'); return ''; });

  useImperativeHandle(visible ? ref : null, () => () => {
    if (working) return true;
    if (!confirm) return false;
    setConfirm(false);
    return true;
  }, [working, confirm, setConfirm]);
  useLayoutEffect(() => {
    if (!confirm || !visible) return;
    cancel.current?.focus({ preventScroll: true });
    cancel.current?.closest('.win-logout-confirm')?.scrollIntoView({ block: 'nearest' });
  }, [confirm, visible]);
  const wasConfirming = useRef(false);
  useLayoutEffect(() => {
    if (wasConfirming.current && !confirm) trigger.current?.focus();
    wasConfirming.current = confirm;
  }, [confirm]);

  const forwarding = setHideSenderByDefault && <label className="win-setting-row">
    <Forward />
    <span className="win-setting-detail">{hideSenderLabel}<small>{hideSenderHint(canSyncForwarding)}</small></span>
    <input type="checkbox" role="switch" data-testid="hide-sender-by-default" aria-label={hideSenderLabel}
      checked={!!hideSenderByDefault} onChange={e => setHideSenderByDefault(e.target.checked)} />
  </label>;

  function destination(key: SettingsSection, Icon: typeof Bell, summary?: string) {
    return <button className="win-setting-row win-setting-destination"
      data-testid={key === 'media' ? 'open-media-quality' : 'settings-' + key}
      onClick={() => onSection(key)}>
      <Icon /><span className="win-setting-detail">{settingsTitles[key]}</span>
      {summary && <span>{summary}</span>}<ChevronRight />
    </button>;
  }

  return <div className="win-center win-settings" style={visible ? undefined : { display: 'none' }}>
    <div className="win-form win-preferences">
      {!section && <>
        <div className="win-card">
          <button className="win-setting-row win-setting-profile" data-testid="settings-profile" onClick={onProfile}>
            <Avatar person={account} size={44} />
            <span className="win-setting-detail"><bdi className="win-truncate">{account.name}</bdi><small>My Profile</small></span>
            <ChevronRight />
          </button>
          {saved && <button className="win-setting-row" data-testid="settings-saved" onClick={() => onSaved(saved.id)}>
            <Bookmark fill="currentColor" />{saved.name}<ChevronRight />
          </button>}
          {requests && <button className="win-setting-row" data-testid="settings-invitations" onClick={onInvitations}>
            <Link />Invitations<ChevronRight />
          </button>}
        </div>
        <div className="win-card">
          {destination('chats', MessagesSquare)}
          {destination('appearance', Palette, appearanceSummary)}
          {!demo && notificationSummary && destination('notifications', Bell, notificationSummary)}
          {media && destination('media', Images, media.summary)}
        </div>
        {!demo && <div className="win-card">
          {destination('account', LockKeyhole)}
          {destination('node', Server, nodeStatus)}
        </div>}
        {/* Windows has no app menu for version, support and manual update checks. */}
        <div className="win-card"><PrivacySupport /></div>
      </>}
      {section === 'chats' && <>
        {pinLayout && <section>
          <h2>Pinned chats</h2>
          <div className="win-pin-choices" role="radiogroup" aria-label="Pinned chats">
            {pinLayoutLabels.map((label, index) => {
              const rows = index === 1;
              return <label key={label}>
                <input type="radio" name="pin-layout" data-testid={rows ? 'pins-as-rows' : 'pins-as-circles'}
                  checked={pinLayout.value === rows} onChange={() => pinLayout.onValueChange(rows)} />
                <span className="win-pin-layout-sample"><PinDiagram rows={rows} /></span>
                <span>{pinLayout.value === rows && <Check aria-hidden />}{label}</span>
              </label>;
            })}
          </div>
          {pinLayout.detail && <p>{pinLayout.detail}</p>}
        </section>}
        <div className="win-card">
          <label className="win-setting-row">
            <Link />
            <span className="win-setting-detail">{browser.title}<small id="browser-detail">{browser.detail}</small></span>
            <input type="checkbox" role="switch" data-testid="in-app-browser" aria-label={browser.title}
              aria-describedby="browser-detail" checked={browser.value} onChange={event => browser.onValueChange(event.target.checked)} />
          </label>
        </div>
        {transcripts && <div className="win-card">
          <label className="win-setting-row">
            <Mic />
            <span className="win-setting-detail">{transcripts.title}<small id="transcript-detail">{transcripts.detail}</small></span>
            <input type="checkbox" role="switch" data-testid="voice-transcript-sharing" aria-label={transcripts.title}
              aria-describedby="transcript-detail" checked={transcripts.value} onChange={event => transcripts.onValueChange(event.target.checked)} />
          </label>
        </div>}
        {channel.supported && <div className="win-card">
          <label className="win-setting-row">
            <Megaphone />
            <span className="win-setting-detail">{newsTitle}<small>{newsDetail}</small></span>
            <input type="checkbox" role="switch" data-testid="pepper-news" aria-label={newsTitle}
              checked={channel.subscribed} onChange={event => channel.setSubscribed(event.target.checked)} />
          </label>
        </div>}
      </>}
      {section === 'appearance' && <Appearance />}
      {section === 'notifications' && <Notifications />}
      {section === 'media' && media && <section>
        <h2>Sending quality</h2>
        <div className="win-card"><MediaQualityPicker settings={media} /></div>
      </section>}
      {section === 'media' && camera && <section>
        <h2>On this device</h2>
        <div className="win-card"><MediaQualityPicker settings={camera} /></div>
      </section>}
      {section === 'account' && forwarding && <section>
        <h2>Forwarding</h2>
        <div className="win-card">{forwarding}</div>
      </section>}
      {(section === 'account' || (!section && demo)) && <div className="win-card">
        {demo && forwarding}
        {demo && <p>Demo messages stay on this PC and clear when you exit.</p>}
        {confirm ? <div className="win-logout-confirm">
          <h2 aria-live="polite" id="win-logout-question">Log out and clear local messages, including unsent drafts, from this PC?</h2>
          <p>{isLinux ? 'Link this computer from a signed-in phone to sign back in.'
            : 'Sign back in with a link to your node and your saved passkey.'} Your other devices will stay signed in.</p>
          <div className="win-buttons">
            <button className="win-action" ref={cancel} onClick={() => setConfirm(false)} disabled={working}>Cancel</button>
            <button className="win-action danger" aria-describedby="win-logout-question" disabled={working} onClick={logout}>Log out</button>
          </div>
        </div> : <button className="win-setting-row win-setting-logout" data-testid="settings-logout" ref={trigger}
          disabled={working} onClick={demo ? logout : () => setConfirm(true)}><LogOut />{logoutLabel}</button>}
        {feedback}
      </div>}
      {section === 'node' && !demo && <>
        <section>
          <h2>Connection</h2>
          <div className="win-card">
            <div className="win-setting-row"><Network />Route<span>{nodeStatus}</span></div>
            {relayNote && <p>{relayNote}</p>}
            {nodeUpdates ? <button className="win-setting-row" data-testid="node-updates" onClick={nodeUpdates.show}>
              <ArrowDownCircle />
              <span className="win-setting-detail">Node updates<small>{nodeUpdates.summary}</small></span>
              <span>{displayedNodeVersion}</span>
              <ChevronRight />
            </button> : displayedNodeVersion && <div className="win-setting-row" data-testid="node-version">
              <Server />Node version<span>{displayedNodeVersion}</span>
            </div>}
          </div>
        </section>
        {(webAdmin || people) && <section>
          <h2>Access</h2>
          <div className="win-card">
            {webAdmin && <>
              <button className="win-setting-row" aria-expanded={adminExpanded} onClick={toggleAdmin}>
                <Server />{webAdmin.title}<span>{webAdmin.value}</span>
                <ChevronRight style={{ transform: adminExpanded ? 'rotate(90deg)' : undefined }} />
              </button>
              {adminExpanded && <p>{webAdmin.detail}</p>}
            </>}
            {visible && people && <div className="win-setting-invite">
              <AccountInvitation people={people} share={shareText} working={working} perform={perform}
                Button={InvitationButton} note={message => <p>{message}</p>}
                disclosure={(title, hint, expanded, toggle) =>
                  <button className="win-setting-row" data-testid="settings-invite" disabled={working}
                    aria-expanded={expanded} onClick={toggle}>
                    <UserRoundPlus />
                    <span className="win-setting-detail">{title}{!expanded && <small>{hint}</small>}</span>
                    <ChevronRight />
                  </button>} />
            </div>}
            {feedback}
          </div>
        </section>}
        <p>Each account has its own ID and chat history. Node operators can read messages stored on their node.</p>
        <section>
          <h2>Diagnostics</h2>
          <div className="win-card">
            <label className="win-setting-row">
              <Route />
              <span className="win-setting-detail">{routeSwitch.title}<small>{routeSwitch.detail}</small></span>
              <input type="checkbox" role="switch" aria-label={routeSwitch.title} checked={routeSwitch.value}
                onChange={e => routeSwitch.onValueChange(e.target.checked)} />
            </label>
            <label className="win-setting-row">
              <Activity />
              <span className="win-setting-detail">Debug mode<small>Show route and latency during transfers.</small></span>
              <input type="checkbox" role="switch" aria-label="Debug mode" checked={debug}
                onChange={e => setDebugMode(e.target.checked)} />
            </label>
          </div>
        </section>
      </>}
    </div>
  </div>;
}
