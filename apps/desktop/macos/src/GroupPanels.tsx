import { groupChoices } from '../../shared/botContacts';
import { BotBadge, BotReview } from '../../shared/native/Bots';
import { groupBotAccess } from '../../../mobile/bots';
import React, { useState } from 'react';
import { NativeModules, ScrollView, Text, View } from 'react-native';

import { useChat } from '../../../mobile/chatContext';
import { draftGroupAvatar } from '../../../mobile/groups';
import { MemberPresence } from '../../../mobile/MemberPresence';
import type { GroupActions, Person } from '../../../mobile/model';
import { validDisplayName } from '../../../mobile/pairing';
import { PanelHeader } from './PanelHeader';
import { useAction } from './Panels';
import { Avatar, Button, Field, Glyph, MacPressable, Note, s, useColors } from './ui';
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
  const { choices, members, count } = groupChoices(chat, target, selected);
  const choose = actions.canCreateGroupPhoto && NativeModules.PepperAttachments?.pickProfilePhoto;
  const avatar = !target && <Avatar person={draftGroupAvatar(account, choices, members, photo, title)} size={48} />;
  const shown = choices.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  const name = title.trim();
  const invalid = !!name && !validDisplayName(name);
  const disabled = working || count > maxMembers || invalid || (!members.length && (!!target || !name));
  function submit() {
    if (disabled) return;
    void perform(async () => {
      if (props.target) {
        await actions.add(props.target.id, members);
        props.added();
      } else {
        const created = await actions.create(members, name || undefined, photo);
        props.created(created.id);
      }
      return '';
    });
  }
  const close = () => { if (!working) props.close(); };
  React.useImperativeHandle(props.ref, () => close);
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
    <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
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
        <Field autoFocus style={s.fill} value={title} onChangeText={setTitle} onSubmitEditing={submit}
          editable={!working} placeholder={members.length ? 'Group name (optional)' : 'Group name'} />
      </View>}
      {invalid && <Note error>Choose a shorter name without special formatting.</Note>}
      {!target && !members.length && <Note>Choose contacts or name a group just for you.</Note>}
      {target && messages.some(message => message.recipient === target.id) &&
        <Note>People can see chat history. {groupBotAccess}</Note>}
      {feedback}
      <View style={s.row}>
        <Text style={[s.name, s.fill, { color: c.text }]}>Members</Text>
        <Note>{count} of {maxMembers}</Note>
      </View>
      {!!choices.length && <Field autoFocus={!!target} value={query} onChangeText={setQuery} placeholder="Search contacts" />}
      <View style={{ gap: 2 }}>
        {shown.map(person => {
          const checked = members.includes(person.id);
          const locked = working || (!!person.bot && !!members.length) || (!checked && count >= maxMembers);
          return <MacPressable key={person.id} focusable={!locked} accessibilityRole={person.bot ? 'button' : 'checkbox'}
            accessibilityLabel={person.bot ? person.name + ', Bot' : person.name} accessibilityState={{ checked: person.bot ? undefined : checked, disabled: locked }}
            onPress={() => person.bot ? setBotId(person.id) : setSelected(checked ? members.filter(id => id !== person.id) : [...members, person.id])}
            highlight={c.surface} disabled={locked}
            style={[s.row, { padding: 6, borderRadius: 10, opacity: locked ? 0.5 : 1, cursor: locked ? 'auto' : 'pointer' }]}>
            <Avatar person={person} size={32} />
            <Text numberOfLines={1} style={[s.fill, s.name, { color: c.text }]}>{person.name}</Text>
            {person.bot ? <BotBadge c={c} /> : <Glyph name={checked ? 'checkmark.circle.fill' : 'circle'} color={checked ? c.primary : c.muted} size={18} />}
          </MacPressable>;
        })}
        {!shown.length && <Note>{choices.length ? 'No matches' : 'No more contacts to invite.'}</Note>}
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
