import { linkParts } from './channel.page';

describe('linkParts', () => {
  it('leaves plain text alone', () => {
    expect(linkParts('see you at 7')).toEqual([{ text: 'see you at 7' }]);
  });

  it('finds links and keeps trailing punctuation out', () => {
    expect(linkParts('Look: https://example.com/a?b=1. Nice')).toEqual([
      { text: 'Look: ' },
      { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
      { text: '. Nice' },
    ]);
  });

  it('adds https:// to www. links', () => {
    expect(linkParts('(www.bar.lt)')).toEqual([
      { text: '(' },
      { text: 'www.bar.lt', href: 'https://www.bar.lt' },
      { text: ')' },
    ]);
  });
});
