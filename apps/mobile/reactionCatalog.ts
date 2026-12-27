import categories from './modules/pepper-actions/ios/resources/reactions.json';

export { categories };
const catalog = categories.flatMap(group => group.emoji.map((emoji, i) => ({ emoji, keywords: group.keywords[i] })));

export function searchReactions(text: string, quick: readonly string[], limit = Infinity) {
  const query = text.toLowerCase().replace(/[:\uFE0F]/g, '').trim();
  const parts = query === '-1' ? [query] : query.split(/[-_\s]+/).filter(Boolean);
  if (!parts.length) return [];
  const phrase = parts.join(' ');
  if (/[^\x00-\x7f]/.test(query)) {
    const exact = catalog.find(({ emoji }) => emoji.replace(/\uFE0F/g, '') === query);
    if (exact) return [exact];
  }

  // Match the native picker's four tiers in catalog order. Only retain the
  // first row's worth of hits per tier when completing a draft.
  const tiers: (typeof catalog)[] = [[], [], [], []];
  const word = ' ' + phrase + ' ';
  for (const entry of catalog) {
    const { emoji, keywords } = entry;
    if (!keywords.includes(parts[0]) || (parts.length > 1 && !parts.every(part => keywords.includes(part)))) continue;
    const tier = keywords === phrase ? 0 : quick.includes(emoji) ? 1 : (' ' + keywords + ' ').includes(word) ? 2 : 3;
    if (tiers[tier].length < limit) tiers[tier].push(entry);
  }
  return tiers.flat().slice(0, limit);
}
