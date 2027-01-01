import { groupChoices } from '../../shared/botContacts';
import { BotBadge, BotReview } from '../../shared/native/Bots';
import { groupBotAccess } from '../../../mobile/bots';
import React, { useState } from 'react';
import { NativeModules, ScrollView, Text, View } from 'react-native';

import { useChat } from '../../../mobile/chatContext';
import { draftGroupAvatar } from '../../../mobile/groups';
import { useGroupBots } from '../../../mobile/useGroupBots';
import { MemberPresence } from '../../../mobile/MemberPresence';
import type { GroupActions, Person } from '../../../mobile/model';
import { validDisplayName } from '../../../mobile/pairing';
import { PanelHeader } from './PanelHeader';
import { useAction } from './Panels';
import { Avatar, Button, Field, focusMacControl, Glyph, MacPressable, Note, s, useColors } from './ui';
import { maxMembers, useGroupDetails } from '../../shared/useGroupDetails';

type Picker = { actions: GroupActions; back: boolean; close: () => void; ref?: React.Ref<() => void> } & (
  { target?: undefined; created: (id: string) => void } |
  { target: Person; added: () => void }
);

export function GroupPicker(props: Picker) {
  const c = useColors();
  const chat = useChat();
  const { account, messages } = chat;
  const [botId, setBotId] = useState<string>();
  const { target, actions } = props;
  const [title, setTitle] = useState('');
  const [photo, setPhoto] = useState<string>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const { working, perform, feedback } = useAction();
  const { choices, members, count: people } = groupChoices(chat, target, selected);
  const picks = useGroupBots(chat, !target);
  const { review } = picks;
  const count = people + picks.ids.length;
  const hasBots = !target && choices.some(p => p.bot);
  const focus = React.useRef<View>(null);
  const list = React.useRef<ScrollView>(null);
  const scrollY = React.useRef(0);
  const [reviewed, setReviewed] = useState<{ id: string; y: number }>();
  React.useLayoutEffect(() => {
    if (!reviewed) return;
    // Enter the review on Back, then return to the row that opened it.
    const frame = requestAnimationFrame(() => {
      list.current?.scrollTo({ y: reviewed.y, animated: false });
      focusMacControl(focus.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewed, review?.stale]);
  const choose = actions.canCreateGroupPhoto && NativeModules.PepperAttachments?.pickProfilePhoto;
  const avatar = !target && <Avatar person={draftGroupAvatar(account, choices, [...members, ...picks.ids], photo, title)} size={48} />;
  const section = picks.section(choices, query);
  const name = title.trim();
  const invalid = !!name && !validDisplayName(name);
  const disabled = working || !!picks.error || !!review || count > maxMembers || invalid || (!members.length && (!!target || !name));
  function submit() {
    if (disabled) return;
    if (picks.ids.length) list.current?.scrollTo({ y: 0, animated: false });
    void perform(async () => {
      if (props.target) {
        await actions.add(props.target.id, members);
        props.added();
      } else {
        const created = await picks.create(actions, members, name || undefined, photo);
        props.created(created.id);
      }
      return '';
    });
  }
  const close = () => {
    if (working) return;
    if (review) review.cancel();
    else props.close();
  };
  function choiceRow(person: Person) {
    const existingBot = !!target && !!person.bot;
    const checked = person.bot ? !!picks.selected(person.id) : members.includes(person.id);
    const locked = working || (existingBot && !!members.length) || (!checked && count >= maxMembers);
    const detail = !target && person.bot ? picks.label(person.id) || person.bot.operator : undefined;
    const label = existingBot ? person.name + ', Bot' : detail ? person.name + ', ' + detail : person.name;
    function toggle() {
      if (!person.bot) setSelected(checked ? members.filter(id => id !== person.id) : [...members, person.id]);
      else if (target) setBotId(person.id);
      else {
        if (!checked) setReviewed({ id: person.id, y: scrollY.current });
        picks.toggle(person);
      }
    }
    return <MacPressable key={person.id} ref={reviewed?.id === person.id ? focus : undefined}
      focusable={!locked} accessibilityRole={existingBot ? 'button' : 'checkbox'} accessibilityLabel={label}
      accessibilityState={{ checked: existingBot ? undefined : checked, disabled: locked }}
      onPress={toggle} highlight={c.surface} disabled={locked}
      style={[s.row, { padding: 6, borderRadius: 10, opacity: locked ? 0.5 : 1, cursor: locked ? 'auto' : 'pointer' }]}>
      <Avatar person={person} size={32} />
      <View style={s.fill}>
        <Text numberOfLines={1} style={[s.name, { color: c.text }]}>{person.name}</Text>
        {!!detail && <Text numberOfLines={1} style={[s.note, { color: c.muted }]}>{detail}</Text>}
      </View>
      {existingBot ? <BotBadge c={c} /> :
        <Glyph name={checked ? 'checkmark.circle.fill' : 'circle'} color={checked ? c.primary : c.muted} size={18} />}
    </MacPressable>;
  }
  React.useImperativeHandle(props.ref, () => close);
  if (review) return <>
    <PanelHeader title="New group" back close={close} closeRef={focus} />
    <ScrollView key="review" keyboardShouldPersistTaps="handled"
      contentContainerStyle={[s.page, { justifyContent: 'flex-start', paddingTop: 4 }]}>
      <View style={[s.form, { maxWidth: 420 }]}>
        <View style={s.row}>
          <Avatar person={review.person} size={42} />
          <Text accessibilityRole="header" style={[s.fill, s.name, { color: c.text, fontSize: 16 }]}>{review.title}</Text>
        </View>
        <Note error={review.stale}>{review.explanation}</Note>
        {review.canAllowUpdates && !review.stale &&
          <MacPressable accessibilityRole="checkbox" accessibilityLabel="Allow updates" accessibilityHint={review.updatesHint}
            accessibilityState={{ checked: review.allowUpdates }} focusable highlight={c.selection}
            style={[s.row, { padding: 10, borderRadius: 10, backgroundColor: c.panel, cursor: 'pointer' }]}
            onPress={() => review.setUpdates(!review.allowUpdates)}>
            <Glyph name={review.allowUpdates ? 'checkmark.square.fill' : 'square'} size={17}
              color={review.allowUpdates ? c.primary : c.muted} />
            <View style={[s.fill, { gap: 3 }]}>
              <Text style={[s.name, { color: c.text }]}>Allow updates</Text>
              <Note>{review.updatesHint}</Note>
            </View>
          </MacPressable>}
        <View style={[s.row, { justifyContent: 'flex-end', flexWrap: 'wrap' }]}>
          <Button label="Cancel" onPress={review.cancel} />
          <Button label={review.confirmLabel} primary disabled={review.stale} onPress={review.confirm} />
        </View>
      </View>
    </ScrollView>
  </>;
  if (botId && props.target) return <>
    <PanelHeader title="Add bot" back close={close} />
    <ScrollView contentContainerStyle={[s.page, { justifyContent: 'flex-start' }]}>
    <View style={s.form}>
      <BotReview chat={chat} id={botId} group={props.target.id} Button={Button} c={c}
        cancel={() => setBotId(undefined)} done={props.added} />
    </View>
    </ScrollView>
  </>;
  return <>
    <PanelHeader title={target ? 'Add members' : 'New group'} back={props.back} close={close} disabled={working}
      action={<Button primary label={target ? 'Invite' : 'Create'} disabled={disabled} onPress={submit} />} />
    <ScrollView ref={list} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
      onScroll={hasBots ? e => { scrollY.current = e.nativeEvent.contentOffset.y; } : undefined}
      contentContainerStyle={[s.page, { justifyContent: 'flex-start', paddingTop: 4 }]}>
    <View style={[s.form, { maxWidth: 420 }]}>
      {!target && <View style={s.row}>
        <View>
          {choose ? <MacPressable accessibilityRole="button" accessibilityLabel={photo ? 'Change group photo' : 'Add group photo'}
            disabled={working} focusable={!working} style={{ paddingRight: 7, paddingVertical: 7, cursor: working ? 'auto' : 'pointer' }}
            onPress={() => perform(async () => {
              const selectedPhoto = await choose();
              if (selectedPhoto) setPhoto(selectedPhoto);
              return '';
            }, 'Couldn’t open the photo. Choose another image.')}>
            {avatar}
            <View pointerEvents="none" style={[s.center, { position: 'absolute', right: 0, bottom: 0, width: 22,
              height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.background, backgroundColor: c.primary }]}>
              <Glyph name="camera.fill" size={12} color={c.onPrimary} />
            </View>
          </MacPressable> : avatar}
          {photo && <MacPressable accessibilityRole="button" accessibilityLabel="Remove group photo" disabled={working}
            focusable={!working} onPress={() => setPhoto(undefined)} style={[s.center, { position: 'absolute', top: 0, right: 0,
              width: 20, height: 20, borderRadius: 10, backgroundColor: c.background, cursor: working ? 'auto' : 'pointer' }]}>
            <Glyph name="xmark.circle.fill" color={c.muted} size={16} />
          </MacPressable>}
        </View>
        <Field autoFocus={!reviewed} style={s.fill} value={title} onChangeText={setTitle} onSubmitEditing={submit}
          editable={!working} placeholder={members.length ? 'Group name (optional)' : 'Group name'} />
      </View>}
      {invalid && <Note error>Choose a shorter name without special formatting.</Note>}
      {!target && !members.length && (!hasBots || !name) &&
        <Note>{picks.ids.length ? 'Name your group or add a contact.' : 'Choose contacts or name a group just for you.'}</Note>}
      {target && messages.some(message => message.recipient === target.id) &&
        <Note>People can see chat history. {groupBotAccess}</Note>}
      {feedback}
      {!!picks.error && <View style={{ gap: 4, alignItems: 'flex-start' }}>
        <Note error>{picks.error}</Note>
        <Button label="Remove unavailable bots and apps" disabled={working} onPress={picks.removeStale} />
      </View>}
      <View style={s.row}>
        <Text style={[s.name, s.fill, { color: c.text }]}>Members</Text>
        <Note>{count} of {maxMembers}</Note>
      </View>
      {!!choices.length && <Field autoFocus={!!target} value={query} onChangeText={setQuery}
        placeholder={hasBots ? 'Search contacts, bots and apps' : 'Search contacts'} />}
      {section.visible && <View style={{ gap: 2 }}>
        <MacPressable accessibilityRole="button" accessibilityLabel={section.label}
          accessibilityValue={section.count ? { text: section.count + ' selected' } : undefined}
          accessibilityState={{ expanded: section.expanded, disabled: working }}
          focusable={!working} disabled={working} onPress={section.toggle} highlight={c.surface}
          style={[s.row, { padding: 6, borderRadius: 10, minHeight: 36, cursor: working ? 'auto' : 'pointer' }]}>
          <Glyph name={section.expanded ? 'chevron.down' : 'chevron.right'} size={12} color={c.muted} />
          <Text style={[s.name, s.fill, { color: c.text }]}>{section.label}</Text>
          {!!section.count && <Note>{section.count} selected</Note>}
          {!section.expanded && !section.count && <View pointerEvents="none" style={[s.row, { gap: 3 }]}>
            {section.bots.slice(0, 3).map(person => <Avatar key={person.id} person={person} size={22} />)}
          </View>}
        </MacPressable>
        {section.expanded && section.bots.map(choiceRow)}
      </View>}
      <View style={{ gap: 2 }}>
        {section.visible && !!section.people.length && <Note>Contacts</Note>}
        {section.people.map(choiceRow)}
        {!section.visible && !section.people.length && <Note>{choices.length ? 'No matches' : 'No more contacts to invite.'}</Note>}
      </View>
    </View>
    </ScrollView>
  </>;
}

export function GroupDetails({ actions, peer, add, left, openMember }: {
  actions: GroupActions; peer: Person; add: () => void; left: () => void; openMember: (id: string) => void;
}) {
  const c = useColors();
  const { account } = useChat();
  const { working, perform, feedback } = useAction();
  const { members, pending, member, title, setTitle, setConfirm, canSave, invalid, save, canAdd, canLeave, leaving } =
    useGroupDetails(peer, account, actions, working, perform);
  if (!peer.group) return null;
  function memberRow(person: Person, invited: boolean) {
    const { key, name, label, enabled, creator, canRemove, removing, remove } = member(person, invited);
    return <View key={key} style={{ gap: 4 }}>
      <View style={s.row}>
        <MacPressable disabled={!enabled} accessibilityRole={enabled ? 'button' : undefined} focusable={enabled}
          accessibilityLabel={enabled ? 'View profile of ' + name + (person.bot ? ', Bot' : '') : undefined} testID={'group-member-' + person.id}
          onPress={() => openMember(person.id)} highlight={enabled ? c.surface : undefined}
          style={[s.fill, s.row, { borderRadius: 10, padding: 6, marginLeft: -6 }, enabled && { cursor: 'pointer' }]}>
          <Avatar person={person} size={32} />
          <View style={s.fill}>
            <Text style={[s.name, { color: c.text }]} numberOfLines={1}>{name}</Text>
            {invited ? <Note>Invited</Note> : <MemberPresence person={person} colors={c} size={12} />}
          </View>
          {creator && <Note>Creator</Note>}
          {enabled && <Glyph name="chevron.right" size={11} color={c.muted} />}
        </MacPressable>
        {canRemove && !removing && <Button label={label + '…'} disabled={working}
          onPress={() => setConfirm(key)} />}
      </View>
      {canRemove && removing && <View style={[s.row, { justifyContent: 'flex-end' }]}>
        <Button label="Keep" disabled={working} onPress={() => setConfirm(undefined)} />
        <Button danger label={label} disabled={working} onPress={remove} />
      </View>}
    </View>;
  }
  return <View style={{ gap: 12, borderTopColor: c.line, borderTopWidth: 1, paddingTop: 14, marginTop: 12 }}>
    <View style={s.row}>
      <Field style={s.fill} placeholder="Group name" value={title} onChangeText={setTitle}
        onSubmitEditing={save} editable={!working} />
      <Button label="Save" disabled={!canSave} onPress={save} />
    </View>
    {invalid && <Note error>Choose a shorter name without special formatting.</Note>}
    {feedback}
    <View style={s.row}>
      <Text style={[s.name, s.fill, { color: c.text }]}>Members · {members.length}</Text>
      {canAdd &&
        <Button label="Add members" disabled={working} onPress={add} />}
    </View>
    {members.map(person => memberRow(person, false))}
    {pending.map(person => memberRow(person, true))}
    {canLeave && (leaving ? <>
      <Note>Leave this group? You’ll need a new invitation to return.</Note>
      <View style={s.row}>
        <Button label="Cancel" disabled={working} onPress={() => setConfirm(undefined)} />
        <Button danger label="Leave group" disabled={working} onPress={() => perform(async () => {
          await actions.leave(peer.id);
          left();
          return '';
        })} />
      </View>
    </> : <Button danger label="Leave group…" onPress={() => setConfirm('leave')} disabled={working} />)}
  </View>;
}
