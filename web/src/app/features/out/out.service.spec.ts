import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { SUPABASE } from '../../core/supabase';
import { ChatData, ChatSessionChanged } from '../chat/chat.data';
import { OutService } from './out.service';

function setup() {
  vi.useFakeTimers();
  const upload = vi.fn().mockResolvedValue({ error: null });
  const from = vi.fn(() => ({ upload }));
  const setHeader = vi.fn().mockResolvedValue({ data: { id: 'status' }, error: null });
  const rpc = vi.fn(() => ({ setHeader }));
  const senderAuthorization = vi.fn().mockResolvedValue('Bearer test');
  TestBed.configureTestingModule({
    providers: [
      { provide: SUPABASE, useValue: { storage: { from }, rpc } },
      { provide: ClubService, useValue: { clubId: () => null } },
      { provide: AuthService, useValue: { generation: () => 1 } },
      { provide: ChatData, useValue: { senderAuthorization } },
    ],
  });
  const service = TestBed.inject(OutService);
  vi.spyOn(service, 'load').mockResolvedValue(undefined);
  return { service, from, upload, rpc, setHeader, senderAuthorization };
}

describe('club status posting', () => {
  afterEach(() => vi.useRealTimers());

  it('posts hype and a club status photo without mirroring to chat', async () => {
    const { service, from, upload, rpc, setHeader } = setup();
    const blob = new Blob(['image'], { type: 'image/webp' });
    await service.start(
      'club',
      'alice',
      'out',
      'picnic',
      60,
      {
        blob,
        width: 300,
        height: 200,
        ext: 'webp',
      },
      20,
      0,
    );
    expect(from).toHaveBeenCalledExactlyOnceWith('out-photos');
    const path = upload.mock.calls[0][0];
    expect(path).toMatch(/^club\/alice\/[0-9a-f-]{36}\.webp$/);
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      'start_out',
      expect.objectContaining({
        p_mirror: false,
        p_tipsy: 20,
        p_hype: 0,
        p_photo: { path, w: 300, h: 200 },
      }),
    );
    expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer test');
  });

  it('does not publish an open sheet under a replacement account', async () => {
    const { service, rpc, senderAuthorization } = setup();
    senderAuthorization.mockRejectedValue(new ChatSessionChanged());
    await expect(service.start('club', 'alice', 'free', 'picnic', 60, null)).rejects.toBeInstanceOf(
      ChatSessionChanged,
    );
    expect(senderAuthorization).toHaveBeenCalledWith('alice');
    expect(rpc).not.toHaveBeenCalled();
  });
});
