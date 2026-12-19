/**
 * Favourite reactions: the reaction row shows the emoji you use most (recent use counts more);
 * defaults fill the rest and are pushed out by your favourites. Kept on this device.
 */
export const DEFAULT_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];
const KEY = 'gg-reaction-uses';
const SLOTS = DEFAULT_REACTIONS.length;
const DAY = 86_400_000;

type Uses = Record<string, { n: number; at: number }>;

function read(): Uses {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Uses;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** Remembers that you reacted with this emoji. */
export function noteReaction(emoji: string): void {
  const uses = read();
  const u = uses[emoji] ?? { n: 0, at: 0 };
  uses[emoji] = { n: u.n + 1, at: Date.now() };
  // Keep the list small: drop the least used beyond 40.
  const keep = Object.entries(uses)
    .sort((a, b) => score(b[1]) - score(a[1]))
    .slice(0, 40);
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keep)));
}

/** Uses fade over a few weeks, so new favourites can take over. */
function score(u: { n: number; at: number }): number {
  return u.n / (1 + (Date.now() - u.at) / (7 * DAY));
}

/** The six emoji for the reaction row. `available` filters out club emoji that were removed. */
export function favoriteReactions(available: (emoji: string) => boolean = () => true): string[] {
  const used = Object.entries(read())
    .filter(([e]) => available(e))
    .sort((a, b) => score(b[1]) - score(a[1]))
    .map(([e]) => e)
    .slice(0, SLOTS);
  const row = [...used];
  for (const d of DEFAULT_REACTIONS) if (row.length < SLOTS && !row.includes(d)) row.push(d);
  return row;
}
