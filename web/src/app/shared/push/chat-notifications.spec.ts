import { describe, expect, it } from 'vitest';
import { chatTag, summaryText } from './chat-notifications';

describe('chat notifications', () => {
  it('tags a chat by its id without dashes', () => {
    expect(chatTag('aaaa-bb-cc')).toBe('chat:aaaabbcc');
  });

  it('sums the chats into one summary', () => {
    expect(
      summaryText([
        { label: 'General', count: 7, url: '/chat/general', latest: 'Aistė: on my way' },
        { label: 'Meet', count: 2, url: '/chat/weekly' },
        { label: 'Tomas', count: 1, url: '/chat/dm-x', latest: 'hey' },
      ]),
    ).toEqual({
      title: '10 new messages in 3 chats',
      body: 'General (7): Aistė: on my way\nMeet (2)\nTomas (1): hey',
    });
  });

  it('caps big counts', () => {
    const many = [60, 50].map((count, i) => ({ label: `C${i}`, count, url: '/chat/x' }));
    expect(summaryText(many).title).toBe('99+ new messages in 2 chats');
  });
});
