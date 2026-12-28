/** Web addresses (http(s)://… or www.…), without trailing punctuation like "." or ")". */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,:;!?'")\]}]/gi;

/** Splits text into plain text and links (a "www." link gets https:// added). */
export function linkParts(text: string): { text: string; href?: string }[] {
  if (!text.includes('http') && !text.includes('www.')) return [{ text }];
  const out: { text: string; href?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    const href = /^https?:\/\//i.test(m[0]) ? m[0] : `https://${m[0]}`;
    out.push({ text: m[0], href });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out.length ? out : [{ text }];
}
