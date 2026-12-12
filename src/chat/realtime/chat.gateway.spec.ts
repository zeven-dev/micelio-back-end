import { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { Test } from '@nestjs/testing';
import { io, Socket } from 'socket.io-client';
import { ChatService } from '../chat.service';
import { CHAT_CLIENT_EVENTS, CHAT_EVENTS } from './chat-events';
import { ChatGateway } from './chat.gateway';
import { ChatRealtimeService } from './chat-realtime.service';
import { SocketAuthService, SocketUser } from './socket-auth.service';

const CONV = '11111111-1111-4111-8111-111111111111';
const OTHER_CONV = '22222222-2222-4222-8222-222222222222';
const ADA: SocketUser = { id: 'ada', role: 'USER', tv: 0, exp: 9_999_999_999 };
const BOB: SocketUser = { id: 'bob', role: 'USER', tv: 0, exp: 9_999_999_999 };
const EVE: SocketUser = { id: 'eve', role: 'USER', tv: 0, exp: 9_999_999_999 };
const USERS: Record<string, SocketUser> = { 'tok-ada': ADA, 'tok-bob': BOB, 'tok-eve': EVE };

/** Participan ADA y BOB en CONV; EVE no participa en nada. */
const PARTICIPANTS: Record<string, string[]> = { [CONV]: ['ada', 'bob'] };

describe('ChatGateway (socket real)', () => {
  let app: INestApplication;
  let port: number;
  let revalidate: jest.Mock;
  let deliver: boolean;
  let realtime: ChatRealtimeService;
  const open: Socket[] = [];

  beforeAll(async () => {
    revalidate = jest.fn().mockResolvedValue(true);
    deliver = true;
    const module = await Test.createTestingModule({
      providers: [
        ChatGateway,
        ChatRealtimeService,
        {
          provide: SocketAuthService,
          useValue: {
            authenticate: jest.fn(async (token: string) => {
              const user = USERS[token];
              if (!user) throw new Error('bad');
              return user;
            }),
            revalidate,
          },
        },
        {
          provide: ChatService,
          useValue: {
            assertParticipant: jest.fn(async (userId: string, id: string) => {
              if (!PARTICIPANTS[id]?.includes(userId)) throw new Error('404');
            }),
            getTypingAudience: jest.fn(async () => ({ deliver })),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useWebSocketAdapter(new IoAdapter(app));
    await app.listen(0);
    port = (app.getHttpServer().address() as { port: number }).port;
    realtime = module.get(ChatRealtimeService);
  });

  afterEach(() => {
    while (open.length) open.pop()?.close();
  });

  afterAll(async () => {
    await app.close();
  });

  function connect(token?: string): Promise<Socket> {
    const socket = io(`http://localhost:${port}/chat`, {
      auth: token === undefined ? {} : { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    open.push(socket);
    return new Promise((resolve, reject) => {
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', (error) => reject(error));
    });
  }

  const emit = (socket: Socket, event: string, body: unknown) =>
    socket.timeout(2000).emitWithAck(event, body) as Promise<{ ok: boolean }>;

  const next = (socket: Socket, event: string) =>
    new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), 1500);
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  const silent = (socket: Socket, event: string, ms = 300) =>
    new Promise<boolean>((resolve) => {
      let got = false;
      socket.once(event, () => (got = true));
      setTimeout(() => resolve(!got), ms);
    });

  it('rechaza conexiones sin token, con token inválido o con token no-cadena', async () => {
    await expect(connect()).rejects.toThrow('unauthorized');
    await expect(connect('basura')).rejects.toThrow('unauthorized');
    await expect(connect(undefined)).rejects.toThrow('unauthorized');
  });

  it('acepta un token válido y entrega a la room del usuario solo a él', async () => {
    const ada = await connect('tok-ada');
    const eve = await connect('tok-eve');
    const received = next(ada, CHAT_EVENTS.UNREAD_COUNT);
    const eveSilent = silent(eve, CHAT_EVENTS.UNREAD_COUNT);
    realtime.emitToUser('ada', CHAT_EVENTS.UNREAD_COUNT, { count: 1, requests: 0 });
    await expect(received).resolves.toEqual({ count: 1, requests: 0 });
    await expect(eveSilent).resolves.toBe(true);
  });

  it('solo un participante puede unirse a la conversación', async () => {
    const ada = await connect('tok-ada');
    const eve = await connect('tok-eve');
    expect(await emit(ada, CHAT_CLIENT_EVENTS.JOIN, { conversationId: CONV })).toEqual({
      ok: true,
    });
    expect(await emit(eve, CHAT_CLIENT_EVENTS.JOIN, { conversationId: CONV })).toEqual({
      ok: false,
    });
    expect(await emit(ada, CHAT_CLIENT_EVENTS.JOIN, { conversationId: OTHER_CONV })).toEqual({
      ok: false,
    });
    expect(await emit(ada, CHAT_CLIENT_EVENTS.JOIN, { conversationId: 'no-uuid' })).toEqual({
      ok: false,
    });
  });

  it('typing: exige unirse primero y solo llega a la otra parte', async () => {
    const ada = await connect('tok-ada');
    const bob = await connect('tok-bob');
    const eve = await connect('tok-eve');
    // Sin unirse no se puede emitir typing (ni EVE aunque conozca el id).
    expect(
      await emit(eve, CHAT_CLIENT_EVENTS.TYPING, { conversationId: CONV, typing: true }),
    ).toEqual({
      ok: false,
    });
    expect(
      await emit(ada, CHAT_CLIENT_EVENTS.TYPING, { conversationId: CONV, typing: true }),
    ).toEqual({
      ok: false,
    });
    await emit(ada, CHAT_CLIENT_EVENTS.JOIN, { conversationId: CONV });
    await emit(bob, CHAT_CLIENT_EVENTS.JOIN, { conversationId: CONV });
    const bobGets = next(bob, CHAT_EVENTS.TYPING);
    const eveSilent = silent(eve, CHAT_EVENTS.TYPING);
    const adaSilent = silent(ada, CHAT_EVENTS.TYPING);
    await emit(ada, CHAT_CLIENT_EVENTS.TYPING, { conversationId: CONV, typing: true });
    await expect(bobGets).resolves.toEqual({ conversationId: CONV, userId: 'ada', typing: true });
    await expect(eveSilent).resolves.toBe(true);
    await expect(adaSilent).resolves.toBe(true);
  });

  it('typing no se entrega a un solicitante en espera', async () => {
    const ada = await connect('tok-ada');
    const bob = await connect('tok-bob');
    await emit(ada, CHAT_CLIENT_EVENTS.JOIN, { conversationId: CONV });
    await emit(bob, CHAT_CLIENT_EVENTS.JOIN, { conversationId: CONV });
    deliver = false;
    const adaSilent = silent(ada, CHAT_EVENTS.TYPING);
    await emit(bob, CHAT_CLIENT_EVENTS.TYPING, { conversationId: CONV, typing: true });
    await expect(adaSilent).resolves.toBe(true);
    deliver = true;
  });

  it('un evento con la sesión revocada desconecta y avisa', async () => {
    const ada = await connect('tok-ada');
    const expired = next(ada, CHAT_EVENTS.SESSION_EXPIRED);
    const closed = new Promise((resolve) => ada.once('disconnect', resolve));
    revalidate.mockResolvedValueOnce(false);
    // Fuerza que toque revalidar: marca la última comprobación como vieja en el servidor.
    const gateway = app.get(ChatGateway) as unknown as {
      namespace: { sockets: Map<string, { data: { checkedAt: number } }> };
    };
    for (const serverSocket of gateway.namespace.sockets.values()) {
      serverSocket.data.checkedAt = 0;
    }
    const result = await emit(ada, CHAT_CLIENT_EVENTS.JOIN, { conversationId: CONV }).catch(() => ({
      ok: false,
    }));
    expect(result).toEqual({ ok: false });
    await expired;
    await closed;
  });

  it('el barrido periódico desconecta a quien ya no es válido', async () => {
    const ada = await connect('tok-ada');
    const bob = await connect('tok-bob');
    revalidate.mockImplementation(async (user: SocketUser) => user.id !== 'ada');
    const closed = new Promise((resolve) => ada.once('disconnect', resolve));
    const gateway = app.get(ChatGateway);
    await gateway.revalidateAll();
    await closed;
    expect(ada.connected).toBe(false);
    expect(bob.connected).toBe(true);
    revalidate.mockResolvedValue(true);
  });
});
