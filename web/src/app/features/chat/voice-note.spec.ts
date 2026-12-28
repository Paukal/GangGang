import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { ChatData } from './chat.data';
import { VoiceNote } from './voice-note';

describe('voice note receipts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('only reports an unplayed note once playback actually starts', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    const play = vi
      .fn()
      .mockRejectedValueOnce(new Error('Playback blocked'))
      .mockResolvedValue(undefined);
    vi.stubGlobal(
      'Audio',
      class {
        play = play;
        pause = vi.fn();
        addEventListener = vi.fn();
      },
    );
    TestBed.configureTestingModule({ providers: [{ provide: ChatData, useValue: {} }] });
    const fixture = TestBed.createComponent(VoiceNote);
    fixture.componentRef.setInput('localUrl', 'blob:voice');
    fixture.componentRef.setInput('unplayed', true);
    const note = fixture.componentInstance;
    const played = vi.fn();
    note.played.subscribe(played);
    await note['toggle']();
    expect(played).not.toHaveBeenCalled();
    await note['toggle']();
    expect(played).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('unplayed', false);
    await note['toggle']();
    expect(played).toHaveBeenCalledTimes(1);
  });
});
