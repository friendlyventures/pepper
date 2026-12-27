import { type ReactNode, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { chatBackLabel } from './jumpToLatest';

export function useChatBack(counts: Record<string, number> | undefined, peer: string, toSearch = false) {
  return useMemo(() => toSearch
    ? { label: 'Back to search results', badge: undefined }
    : chatBackLabel(counts, peer), [counts, peer, toSearch]);
}

// Anchor outside the native glass or ripple surface so its clip doesn't
// cut off the count. The button remains the only accessibility target.
export function ChatBackBadge({ counts, peer, colors, desktop, toSearch, children }: {
  counts?: Record<string, number>;
  peer: string;
  colors: { primary: string; onPrimary: string };
  desktop?: boolean;
  toSearch?: boolean;
  children: (label: string) => ReactNode;
}) {
  const { label, badge } = useChatBack(counts, peer, toSearch);
  return <View pointerEvents="box-none" collapsable={false}>
    {children(label)}
    {badge && <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[styles.badge, desktop && styles.compact, { backgroundColor: colors.primary }]}>
      <Text accessible={false} numberOfLines={1} maxFontSizeMultiplier={1.1}
        style={[styles.count, desktop && styles.small, { color: colors.onPrimary }]}>{badge}</Text>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute', end: -5, top: -6, minWidth: 19, minHeight: 19, paddingHorizontal: 5,
    borderRadius: 11, alignItems: 'center', justifyContent: 'center',
  },
  compact: { top: -5, minWidth: 16, minHeight: 16, paddingHorizontal: 4 },
  count: { fontSize: 12, fontWeight: '600', lineHeight: 15, fontVariant: ['tabular-nums'] },
  small: { fontSize: 11, lineHeight: 13 },
});
