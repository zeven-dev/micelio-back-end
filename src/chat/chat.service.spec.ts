import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConversationStatus } from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import { DOMAIN_EVENTS } from '../events/domain-events';
import { PrismaService } from '../prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { StorageService } from '../storage/storage.service';
import { UsersService } from '../users/users.service';
import { ChatService, orderedPair } from './chat.service';
import { ChatRealtimeService } from './realtime/chat-realtime.service';

const ME = 'user-b';
const ADA = 'user-a'; // ADA < ME: el par queda (ADA, ME)
const EVE = 'user-z';
const CONV = 'conv-1';
const NOW = new Date('2026-12-12T10:00:00.000Z');

function conversation(over: Record<string, unknown> = {}) {
  return {
    id: CONV,
    userAId: ADA,
    userBId: ME,
    requesterId: null,
    status: ConversationStatus.ACTIVE,
    lastMessageAt: NOW,
    createdAt: NOW,
    ...over,
  };
}

function message(over: Record<string, unknown> = {}) {
  return {
    id: 'm-1',
    conversationId: CONV,
    senderId: ME,
    body: 'hola',
    imageKey: null,
    imageWidth: null,
    imageHeight: null,
    createdAt: NOW,
    deletedAt: null,
    ...over,
  };
}

describe('ChatService', () => {
  let service: ChatService;
  let prisma: {
    conversation: Record<
      'findUnique' | 'findFirst' | 'findMany' | 'create' | 'update' | 'count' | 'findUniqueOrThrow',
      jest.Mock
    >;
    message: Record<'findMany' | 'findFirst' | 'findUnique' | 'create' | 'update', jest.Mock>;
    conversationParticipant: Record<'findMany' | 'updateMany', jest.Mock>;
    $queryRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let users: { filterActiveUserIds: jest.Mock; getPublicViewsByIds: jest.Mock };
  let social: { areMutual: jest.Mock };
  let admin: { recordChatView: jest.Mock };
  let storage: Record<
    'getSignedDownload' | 'getSignedUploadUrl' | 'headObject' | 'delete',
    jest.Mock
  >;
  let events: { emit: jest.Mock };
  let realtime: { emitToUser: jest.Mock; emitToConversation: jest.Mock };

  beforeEach(() => {
    prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(conversation()),
        findMany: jest.fn().mockResolvedValue([]),
        findUniqueOrThrow: jest.fn(),
        create: jest.fn(async (args: { data: Record<string, unknown> }) =>
          conversation({ ...args.data, lastMessageAt: null }),
        ),
        update: jest.fn(async (args: { data: Record<string, unknown> }) => conversation(args.data)),
        count: jest.fn().mockResolvedValue(0),
      },
      message: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => message(args.data)),
        update: jest.fn(),
      },
      conversationParticipant: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    users = {
      filterActiveUserIds: jest.fn(async (ids: string[]) => new Set(ids)),
      getPublicViewsByIds: jest.fn(
        async (ids: string[]) => new Map(ids.map((id) => [id, { id, username: id }])),
      ),
    };
    social = { areMutual: jest.fn().mockResolvedValue(true) };
    admin = { recordChatView: jest.fn().mockResolvedValue(undefined) };
    storage = {
      getSignedDownload: jest.fn(async (key: string) => ({
        url: `https://s3/${key}`,
        expiresAt: NOW,
      })),
      getSignedUploadUrl: jest.fn().mockResolvedValue('https://s3/upload'),
      headObject: jest.fn().mockResolvedValue({ size: 1000 }),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    events = { emit: jest.fn() };
    realtime = { emitToUser: jest.fn(), emitToConversation: jest.fn() };
    const config = {
      get: jest.fn((key: string) => (key === 'uploads.maxImageMb' ? 1 : 300)),
    };
    service = new ChatService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      social as unknown as SocialService,
      admin as unknown as AdminService,
      config as unknown as ConfigService,
      events as unknown as EventEmitter2,
      storage as unknown as StorageService,
      realtime as unknown as ChatRealtimeService,
    );
  });

  describe('open', () => {
    it('ordena el par sin importar quién abre', () => {
      expect(orderedPair(ME, ADA)).toEqual([ADA, ME]);
      expect(orderedPair(ADA, ME)).toEqual([ADA, ME]);
    });

    it('rechaza escribirse a uno mismo', async () => {
      await expect(service.open(ME, ME)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404 si el otro está suspendido o no existe', async () => {
      users.filterActiveUserIds.mockResolvedValue(new Set());
      await expect(service.open(ME, ADA)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('con follow mutuo nace ACTIVE, con ambos participantes', async () => {
      await service.open(ME, ADA);
      const data = prisma.conversation.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        userAId: ADA,
        userBId: ME,
        status: ConversationStatus.ACTIVE,
        requesterId: null,
      });
      expect(data.participants.create).toHaveLength(2);
    });

    it('sin follow mutuo nace PENDING con el solicitante', async () => {
      social.areMutual.mockResolvedValue(false);
      await service.open(ME, ADA);
      expect(prisma.conversation.create.mock.calls[0][0].data).toMatchObject({
        status: ConversationStatus.PENDING,
        requesterId: ME,
      });
    });

    it('si ya existe la devuelve sin crear otra', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversation());
      await service.open(ME, ADA);
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    });
  });

  describe('autorización', () => {
    beforeEach(() => prisma.conversation.findFirst.mockResolvedValue(null));

    it('un no participante recibe 404 en todo acceso por conversación', async () => {
      const calls = [
        () => service.getConversation(EVE, CONV),
        () => service.listMessages(EVE, CONV, {}),
        () => service.send(EVE, CONV, { text: 'hola' }),
        () => service.markRead(EVE, CONV),
        () => service.accept(EVE, CONV),
        () => service.decline(EVE, CONV),
        () => service.presignImage(EVE, CONV, { mimeType: 'image/png', size: 10 }),
      ];
      for (const call of calls) await expect(call()).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.message.findMany).not.toHaveBeenCalled();
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('la consulta siempre filtra por participante', async () => {
      await service.listMessages(EVE, CONV, {}).catch(() => undefined);
      expect(prisma.conversation.findFirst.mock.calls[0][0].where).toEqual({
        id: CONV,
        OR: [{ userAId: EVE }, { userBId: EVE }],
      });
    });
  });

  describe('send', () => {
    it('rechaza mensajes vacíos', async () => {
      await expect(service.send(ME, CONV, { text: '   ' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('envía, actualiza la conversación, marca leído al remitente y emite el evento', async () => {
      const result = await service.send(ME, CONV, { text: '  hola  ' });
      expect(prisma.message.create.mock.calls[0][0].data.body).toBe('hola');
      expect(prisma.conversation.update.mock.calls[0][0].data.lastMessageAt).toBeInstanceOf(Date);
      expect(prisma.conversationParticipant.updateMany).toHaveBeenCalled();
      expect(result.text).toBe('hola');
      expect(events.emit).toHaveBeenCalledWith(
        DOMAIN_EVENTS.MESSAGE_SENT,
        expect.objectContaining({ senderId: ME, recipientIds: [ADA] }),
      );
    });

    it('no se puede escribir a una cuenta no disponible', async () => {
      users.filterActiveUserIds.mockResolvedValue(new Set());
      await expect(service.send(ME, CONV, { text: 'hola' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('primer mensaje sin follow mutuo: PENDING con yo como solicitante', async () => {
      social.areMutual.mockResolvedValue(false);
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ lastMessageAt: null, status: ConversationStatus.ACTIVE }),
      );
      await service.send(ME, CONV, { text: 'hola' });
      expect(prisma.conversation.update.mock.calls[0][0].data).toMatchObject({
        status: ConversationStatus.PENDING,
        requesterId: ME,
      });
    });

    it('el solicitante solo puede enviar un mensaje mientras no lo acepten', async () => {
      social.areMutual.mockResolvedValue(false);
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ME }),
      );
      await expect(service.send(ME, CONV, { text: 'otra vez' })).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('rechazada: el solicitante sigue sin poder escribir (rechazo silencioso)', async () => {
      social.areMutual.mockResolvedValue(false);
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.DECLINED, requesterId: ME }),
      );
      await expect(service.send(ME, CONV, { text: 'hola?' })).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('el receptor que responde acepta la solicitud', async () => {
      social.areMutual.mockResolvedValue(false);
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ADA }),
      );
      await service.send(ME, CONV, { text: 'hola' });
      expect(prisma.conversation.update.mock.calls[0][0].data.status).toBe(
        ConversationStatus.ACTIVE,
      );
    });

    it('un follow mutuo posterior convierte la solicitud en conversación', async () => {
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ME }),
      );
      await service.send(ME, CONV, { text: 'ya nos seguimos' });
      expect(prisma.conversation.update.mock.calls[0][0].data.status).toBe(
        ConversationStatus.ACTIVE,
      );
    });

    describe('imágenes', () => {
      const key = `users/${ME}/chat/${CONV}/abc.png`;

      it('acepta una imagen propia ya subida', async () => {
        const result = await service.send(ME, CONV, {
          imageKey: key,
          imageWidth: 10,
          imageHeight: 20,
        });
        expect(storage.headObject).toHaveBeenCalledWith(key);
        expect(result.image).toMatchObject({ width: 10, height: 20 });
      });

      it('rechaza una key de otro usuario o de otra conversación', async () => {
        for (const bad of [
          `users/${ADA}/chat/${CONV}/abc.png`,
          `users/${ME}/chat/otra/abc.png`,
          `users/${ME}/uploads/abc.png`,
        ]) {
          await expect(service.send(ME, CONV, { imageKey: bad })).rejects.toBeInstanceOf(
            BadRequestException,
          );
        }
        expect(storage.headObject).not.toHaveBeenCalled();
      });

      it('404 si no llegó a S3 y 413 (borrándola) si pesa de más', async () => {
        storage.headObject.mockResolvedValueOnce(null);
        await expect(service.send(ME, CONV, { imageKey: key })).rejects.toBeInstanceOf(
          NotFoundException,
        );
        storage.headObject.mockResolvedValueOnce({ size: 5 * 1024 * 1024 });
        await expect(service.send(ME, CONV, { imageKey: key })).rejects.toBeInstanceOf(
          PayloadTooLargeException,
        );
        expect(storage.delete).toHaveBeenCalledWith(key);
      });

      it('presign: solo imágenes dentro del tope, bajo mi prefijo', async () => {
        await expect(
          service.presignImage(ME, CONV, { mimeType: 'video/mp4', size: 10 }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          service.presignImage(ME, CONV, { mimeType: 'image/png', size: 2 * 1024 * 1024 }),
        ).rejects.toBeInstanceOf(PayloadTooLargeException);
        const ok = await service.presignImage(ME, CONV, { mimeType: 'image/png', size: 100 });
        expect(ok.key.startsWith(`users/${ME}/chat/${CONV}/`)).toBe(true);
      });
    });
  });

  describe('solicitudes', () => {
    it('solo el receptor acepta; el solicitante recibe 409', async () => {
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ME }),
      );
      await expect(service.accept(ME, CONV)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.decline(ME, CONV)).rejects.toBeInstanceOf(ConflictException);
    });

    it('aceptar y rechazar como receptor', async () => {
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ADA }),
      );
      await service.accept(ME, CONV);
      expect(prisma.conversation.update.mock.calls[0][0].data.status).toBe(
        ConversationStatus.ACTIVE,
      );
      await service.decline(ME, CONV);
      expect(prisma.conversation.update.mock.calls[1][0].data.status).toBe(
        ConversationStatus.DECLINED,
      );
    });

    it('el rechazo es silencioso: el solicitante ve PENDING y no ve cuándo leyó el otro', async () => {
      prisma.conversation.findMany.mockResolvedValue([
        conversation({ status: ConversationStatus.DECLINED, requesterId: ME }),
      ]);
      prisma.conversationParticipant.findMany.mockResolvedValue([
        { conversationId: CONV, lastReadAt: NOW },
      ]);
      const page = await service.listConversations(ME, {});
      expect(page.items[0]).toMatchObject({
        status: ConversationStatus.PENDING,
        peerLastReadAt: null,
        requestedByMe: true,
      });
    });

    it('una conversación vacía no es solicitud para el otro ni se puede aceptar', async () => {
      const empty = conversation({
        status: ConversationStatus.PENDING,
        requesterId: ADA,
        lastMessageAt: null,
      });
      prisma.conversation.findFirst.mockResolvedValue(empty);
      const dto = await service.getConversation(ME, CONV);
      expect(dto).toMatchObject({ isRequest: false, requestedByMe: false });
      await expect(service.accept(ME, CONV)).rejects.toBeInstanceOf(ConflictException);
    });

    it('presign respeta el límite de la solicitud (409)', async () => {
      social.areMutual.mockResolvedValue(false);
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ME }),
      );
      await expect(
        service.presignImage(ME, CONV, { mimeType: 'image/png', size: 10 }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('una conversación ACTIVE no tiene solicitud que resolver', async () => {
      await expect(service.accept(ME, CONV)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('borrar y leer', () => {
    it('solo se borra el mensaje propio; el ajeno es 404', async () => {
      prisma.message.findUnique.mockResolvedValue(message({ senderId: ADA }));
      await expect(service.deleteMessage(ME, 'm-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.message.update).not.toHaveBeenCalled();
    });

    it('borrar es soft delete e idempotente', async () => {
      prisma.message.findUnique.mockResolvedValue(message());
      const result = await service.deleteMessage(ME, 'm-1');
      expect(prisma.message.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
      expect(result.id).toBe('m-1');
      prisma.message.update.mockClear();
      prisma.message.findUnique.mockResolvedValue(message({ deletedAt: NOW }));
      await service.deleteMessage(ME, 'm-1');
      expect(prisma.message.update).not.toHaveBeenCalled();
    });

    it('los eliminados llegan como tombstone sin texto ni imagen', async () => {
      prisma.message.findMany.mockResolvedValue([
        message({ deletedAt: NOW, imageKey: 'users/x/chat/c/i.png' }),
      ]);
      const page = await service.listMessages(ME, CONV, {});
      expect(page.items[0]).toMatchObject({ deleted: true, text: null, image: null });
      expect(storage.getSignedDownload).not.toHaveBeenCalled();
    });

    it('marcar leído solo toca mi fila de participante', async () => {
      await service.markRead(ME, CONV);
      expect(prisma.conversationParticipant.updateMany.mock.calls[0][0].where).toEqual({
        conversationId: CONV,
        userId: ME,
      });
    });

    it('pagina mensajes por cursor (más nuevos primero)', async () => {
      const rows = [
        message({ id: 'm-3', createdAt: new Date('2026-12-12T10:03:00Z') }),
        message({ id: 'm-2', createdAt: new Date('2026-12-12T10:02:00Z') }),
        message({ id: 'm-1', createdAt: new Date('2026-12-12T10:01:00Z') }),
      ];
      prisma.message.findMany.mockResolvedValue(rows);
      const page = await service.listMessages(ME, CONV, { limit: 2 });
      expect(page.items.map((m) => m.id)).toEqual(['m-3', 'm-2']);
      expect(page.nextCursor).toEqual(expect.any(String));
      await service.listMessages(ME, CONV, { limit: 2, cursor: page.nextCursor! });
      expect(prisma.message.findMany.mock.calls[1][0].where.OR).toBeDefined();
      await expect(service.listMessages(ME, CONV, { cursor: 'basura' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('listas y contadores', () => {
    it('el inbox excluye solicitudes recibidas; requests solo las recibidas', async () => {
      await service.listConversations(ME, {});
      const inbox = JSON.stringify(prisma.conversation.findMany.mock.calls[0][0].where);
      expect(inbox).toContain('"requesterId":"user-b"');
      await service.listConversations(ME, { box: 'requests' });
      const requests = prisma.conversation.findMany.mock.calls[1][0].where;
      expect(JSON.stringify(requests)).toContain('"requesterId":{"not":"user-b"}');
      expect(JSON.stringify(requests)).toContain('"status":"PENDING"');
    });

    it('arma la vista con último mensaje, no leídos y "visto" del otro', async () => {
      prisma.conversation.findMany.mockResolvedValue([conversation()]);
      prisma.message.findFirst.mockResolvedValue(message({ senderId: ADA, body: 'hey' }));
      prisma.$queryRaw.mockResolvedValue([{ conversationId: CONV, count: 3 }]);
      prisma.conversationParticipant.findMany.mockResolvedValue([
        { conversationId: CONV, lastReadAt: NOW },
      ]);
      const page = await service.listConversations(ME, {});
      expect(page.items[0]).toMatchObject({
        unreadCount: 3,
        peerLastReadAt: NOW,
        canSend: true,
        isRequest: false,
        lastMessage: { text: 'hey', deleted: false },
      });
    });

    it('una solicitud recibida se marca como isRequest', async () => {
      prisma.conversation.findMany.mockResolvedValue([
        conversation({ status: ConversationStatus.PENDING, requesterId: ADA }),
      ]);
      const page = await service.listConversations(ME, { box: 'requests' });
      expect(page.items[0]).toMatchObject({ isRequest: true, requestedByMe: false });
    });

    it('unread-count devuelve conversaciones con no leídos y solicitudes', async () => {
      prisma.$queryRaw.mockResolvedValue([{ count: 2 }]);
      prisma.conversation.count.mockResolvedValue(4);
      expect(await service.unreadCount(ME)).toEqual({ count: 2, requests: 4 });
    });
  });

  describe('tiempo real (sockets)', () => {
    const emitsTo = (userId: string, event: string) =>
      realtime.emitToUser.mock.calls.filter(([id, name]) => id === userId && name === event);

    it('enviar: message:new a ambos y conversation:updated con la vista de cada uno', async () => {
      await service.send(ME, CONV, { text: 'hola' });
      for (const user of [ME, ADA]) {
        expect(emitsTo(user, 'message:new')).toHaveLength(1);
        expect(emitsTo(user, 'conversation:updated')).toHaveLength(1);
        expect(emitsTo(user, 'unread:count')).toHaveLength(1);
      }
      expect(emitsTo(ADA, 'message:new')[0][2]).toMatchObject({
        conversationId: CONV,
        message: { text: 'hola' },
      });
      // Cada uno recibe SU vista (peer distinto), no la del otro.
      expect(emitsTo(ME, 'conversation:updated')[0][2].conversation.peer.id).toBe(ADA);
      expect(emitsTo(ADA, 'conversation:updated')[0][2].conversation.peer.id).toBe(ME);
    });

    it('primer mensaje sin follow mutuo: request:new solo al receptor', async () => {
      social.areMutual.mockResolvedValue(false);
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ lastMessageAt: null, status: ConversationStatus.PENDING, requesterId: ME }),
      );
      prisma.conversation.update.mockImplementation(async (args: { data: object }) =>
        conversation({ ...args.data, lastMessageAt: NOW }),
      );
      await service.send(ME, CONV, { text: 'hola' });
      expect(emitsTo(ADA, 'request:new')).toHaveLength(1);
      expect(emitsTo(ME, 'request:new')).toHaveLength(0);
      expect(emitsTo(ADA, 'request:new')[0][2].conversation.isRequest).toBe(true);
    });

    it('rechazar: el solicitante NO recibe ningún evento; solo quien rechazó', async () => {
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ADA }),
      );
      await service.decline(ME, CONV);
      expect(emitsTo(ME, 'request:declined')).toHaveLength(1);
      expect(realtime.emitToUser.mock.calls.filter(([id]) => id === ADA)).toHaveLength(0);
    });

    it('aceptar: request:accepted al solicitante y conversation:updated a ambos', async () => {
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ADA }),
      );
      prisma.conversation.update.mockResolvedValue(
        conversation({ status: ConversationStatus.ACTIVE, requesterId: ADA }),
      );
      await service.accept(ME, CONV);
      expect(emitsTo(ADA, 'request:accepted')).toHaveLength(1);
      expect(emitsTo(ME, 'request:accepted')).toHaveLength(0);
      expect(emitsTo(ADA, 'conversation:updated')).toHaveLength(1);
      expect(emitsTo(ME, 'conversation:updated')).toHaveLength(1);
    });

    it('leer: "Visto" al otro, pero no a un solicitante que espera', async () => {
      await service.markRead(ME, CONV);
      expect(emitsTo(ADA, 'conversation:read')).toHaveLength(1);
      realtime.emitToUser.mockClear();
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ADA }),
      );
      await service.markRead(ME, CONV);
      expect(emitsTo(ADA, 'conversation:read')).toHaveLength(0);
      expect(emitsTo(ME, 'unread:count')).toHaveLength(1);
    });

    it('borrar: message:deleted a ambos', async () => {
      prisma.message.findUnique.mockResolvedValue(message());
      prisma.conversation.findUnique.mockResolvedValue(conversation());
      await service.deleteMessage(ME, 'm-1');
      expect(emitsTo(ME, 'message:deleted')).toHaveLength(1);
      expect(emitsTo(ADA, 'message:deleted')).toHaveLength(1);
    });

    it('un fallo del socket no rompe la petición REST', async () => {
      realtime.emitToUser.mockImplementation(() => {
        throw new Error('socket caído');
      });
      await expect(service.send(ME, CONV, { text: 'hola' })).resolves.toMatchObject({
        text: 'hola',
      });
    });

    it('typing: se entrega salvo a un solicitante en espera; no participante = 404', async () => {
      expect(await service.getTypingAudience(ME, CONV)).toEqual({ deliver: true });
      prisma.conversation.findFirst.mockResolvedValue(
        conversation({ status: ConversationStatus.PENDING, requesterId: ADA }),
      );
      expect(await service.getTypingAudience(ME, CONV)).toEqual({ deliver: false });
      prisma.conversation.findFirst.mockResolvedValue(null);
      await expect(service.getTypingAudience(EVE, CONV)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.assertParticipant(EVE, CONV)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('admin', () => {
    it('lee los mensajes (con eliminados revelados) y audita la primera página', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversation());
      prisma.message.findMany.mockResolvedValue([message({ deletedAt: NOW })]);
      const page = await service.adminListMessages('admin-1', CONV, {});
      expect(admin.recordChatView).toHaveBeenCalledWith('admin-1', 'CONVERSATION', CONV, {
        participants: [ADA, ME],
        page: 'first',
      });
      expect(page.items[0]).toMatchObject({ deleted: true, text: 'hola', deletedAt: NOW });
    });

    it('audita también las páginas con cursor (no hay atajo sin rastro)', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversation());
      const cursor = Buffer.from(JSON.stringify({ c: NOW.toISOString(), id: 'm-1' })).toString(
        'base64url',
      );
      await service.adminListMessages('admin-1', CONV, { cursor });
      expect(admin.recordChatView).toHaveBeenCalledTimes(1);
    });

    it('lista las conversaciones de un usuario y audita', async () => {
      prisma.conversation.findMany.mockResolvedValue([conversation()]);
      const page = await service.adminListConversations('admin-1', ME, {});
      expect(admin.recordChatView).toHaveBeenCalledWith('admin-1', 'USER', ME, { page: 'first' });
      expect(page.items[0].participants).toHaveLength(2);
    });

    it('404 si la conversación no existe', async () => {
      await expect(service.adminListMessages('admin-1', CONV, {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(admin.recordChatView).not.toHaveBeenCalled();
    });
  });
});
