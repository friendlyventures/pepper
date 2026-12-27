import 'fast-text-encoding';
import 'react-native-url-polyfill/auto';
// Register native storage before the shared mailbox restores its pending uploads.
import './src/attachmentIO';
import React from 'react';
import { AppRegistry, Text, View } from 'react-native';
import { Mark, Note, s, useColors } from './src/ui';

function ArchiveUnavailable() {
  const c = useColors();
  return (
    <View style={[s.page, { gap: 12, backgroundColor: c.background }]}>
      <Mark />
      <Text style={[s.title, { color: c.text }]}>Couldn’t open your local archive</Text>
      <Note>Check your Mac’s free space and file permissions, then quit and reopen Pepper.</Note>
    </View>
  );
}

// The shared mailbox opens SQLite at import time. Load it before the rest of
// the app so an inaccessible archive never looks like a signed-out session.
function loadRoot() {
  try {
    require('../../mobile/mailbox');
  } catch {
    return ArchiveUnavailable;
  }
  return require('./src/App').default;
}

const Root = loadRoot();
AppRegistry.registerComponent('Pepper', () => Root);
