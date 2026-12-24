import type { PeerPacket } from '@periberri/hal';
import { describe, expect, it } from 'vitest';
import { LoopbackRooms } from './loopbackRooms.ts';
import { joinRoom } from './room.ts';
import { MAX_MEMBERS, MAX_SIGNAL_CHARS, newRoomRecord, parseClientSignal, roomNameIn, SignalRoom, type ServerSignal } from './signal.ts';

const SERVER = 'https://game.example';
const join = (net: LoopbackRooms, room = 'r') => joinRoom(net, { server: SERVER, room });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('joinRoom', () => {
  it('makes the first member the host, and connects a guest to it both ways', async () => {
    const net = new LoopbackRooms();
    const host = await join(net);
    const opened: string[] = [];
    host.onPeerOpen((id) => opened.push(id));
    const guest = await join(net);

    expect(host.isHost).toBe(true);
    expect(guest.isHost).toBe(false);
    expect(guest.hostPeerId).toBe(host.localPeerId);
    expect(opened).toEqual([guest.localPeerId]);

    const heard: PeerPacket[] = [];
    host.onPacket((packet) => heard.push(packet));
    guest.send(guest.hostPeerId, new Uint8Array([1]), 'reliable');
    host.broadcast(new Uint8Array([2]), 'unreliable');
    expect(heard).toEqual([{ peerId: guest.localPeerId, channel: 'reliable', data: new Uint8Array([1]) }]);
    expect(guest.poll()).toEqual([{ peerId: host.localPeerId, channel: 'unreliable', data: new Uint8Array([2]) }]);
    expect(guest.poll()).toEqual([]);
  });

  it('tells the host who left, and the guests that the host did', async () => {
    const net = new LoopbackRooms();
    const host = await join(net);
    const [a, b] = [await join(net), await join(net)];
    const gone: string[] = [];
    let ended = 0;
    host.onPeerClose((id) => gone.push(id));
    b.onClose(() => ended++);
    a.close();
    await settle();
    expect(gone).toEqual([a.localPeerId]);
    host.close();
    await settle();
    expect(ended).toBe(1);

    expect((await join(net)).isHost).toBe(true);
  });

  it('turns away whoever comes to a full room', async () => {
    const net = new LoopbackRooms();
    for (let i = 0; i < MAX_MEMBERS; i++) await join(net);
    await expect(join(net)).rejects.toMatchObject({ reason: 'full' });
  });

  it('rejects when the host cannot be reached, and when no server answers', async () => {
    const net = new LoopbackRooms();
    await join(net);
    net.reachable = false;
    await expect(join(net)).rejects.toMatchObject({ reason: 'peer' });
    await expect(join(net, 'bad name')).rejects.toMatchObject({ reason: 'signaling' });
  });
});

describe('SignalRoom', () => {
  const openRoom = (members: number) => {
    const inboxes = new Map<number, unknown[]>();
    const closed: number[] = [];
    const room = new SignalRoom(newRoomRecord(), () =>
      [...inboxes].map(([id, inbox]) => ({ id, send: (msg: ServerSignal | string) => inbox.push(msg), close: () => closed.push(id) })),
    );
    for (let i = 0; i < members; i++) inboxes.set(room.admit()!, []);
    return { room, inboxes, closed };
  };
  const signal = (to: number) => JSON.stringify({ to, data: { sdp: { type: 'offer', sdp: 'x' }, extra: 1 } });

  it('passes handshakes between the host and a guest, and none between guests', () => {
    const { room, inboxes } = openRoom(3);
    room.receive(2, signal(1));
    room.receive(2, signal(3));
    expect(inboxes.get(1)).toEqual([{ t: 'signal', from: 2, data: { sdp: { type: 'offer', sdp: 'x' } } }]);
    expect(inboxes.get(3)).toEqual([]);
  });

  it('ends with its host, and ignores the sockets that are still closing', () => {
    const { room, inboxes, closed } = openRoom(2);
    room.leave(1);
    expect(closed).toEqual([2]);
    const next = room.admit()!;
    inboxes.set(next, []);
    room.receive(2, signal(next));
    expect(room.joined(next)).toEqual({ t: 'joined', id: 3, hostId: 3 });
    expect(inboxes.get(next)).toEqual([]);
  });

  it('drops messages that are no handshake', () => {
    expect(parseClientSignal('{')).toBeUndefined();
    expect(parseClientSignal(JSON.stringify({ to: 1, data: { chat: 'hi' } }))).toBeUndefined();
    expect(parseClientSignal(JSON.stringify({ to: 1, data: { ice: { candidate: 'x'.repeat(MAX_SIGNAL_CHARS) } } }))).toBeUndefined();
    expect(roomNameIn(new URL('https://g.example/signal?room='))).toBeUndefined();
  });
});
