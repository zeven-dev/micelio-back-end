import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Conversation, ConversationStatus, Message, Prisma } from '@prisma/client';
import { AdminService } from '../admin/admin.service';
import {
  CursorPage,
  CursorPaginationDto,
  DEFAULT_PAGE_LIMIT,
} from '../common/dto/cursor-pagination.dto';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor.util';
import { isUniqueViolation } from '../common/utils/prisma-errors.util';
import { DOMAIN_EVENTS, MessageSentEvent } from '../events/domain-events';
import { PresignResponseDto } from '../files/dto/presign-response.dto';
import { PrismaService } from '../prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.service';
import { chatImageKey, chatImagePrefix } from '../storage/storage-keys';
import { UsersService } from '../users/users.service';
import { CHAT_EVENTS } from './realtime/chat-events';
import { ChatRealtimeService } from './realtime/chat-realtime.service';
import {
  AdminConversationDto,
  AdminMessageDto,
  ChatUnreadCountDto,
  ConversationDto,
  ConversationsQueryDto,
  DeletedMessageDto,
  LastMessageDto,
  MessageDto,
  ReadDto,
  SendMessageDto,
  PresignChatImageDto,
} from './dto/chat.dto';

const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic'];
const BYTES_PER_MB = 1024 * 1024;
const PREVIEW_MAX_LENGTH = 80;
const UNAVAILABLE = 'Esta cuenta no está disponible';

interface PageCursor {
  c: string;
  id: string;
}

function isPageCursor(value: unknown): value is PageCursor {
  const cursor = value as PageCursor | null;
  return (
    typeof cursor?.c === 'string' &&
    typeof cursor?.id === 'string' &&
    !Number.isNaN(Date.parse(cursor.c))
  );
}

/** El par se guarda siempre ordenado: así `@@unique([userAId, userBId])` cubre ambos sentidos. */
export function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function previewOf(body: string | null): string | null {
  if (!body) return null;
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_MAX_LENGTH ? `${flat.slice(0, PREVIEW_MAX_LENGTH - 1)}…` : flat;
}

/**
 * Mensajes directos 1 a 1. **Toda** lectura o escritura por `conversationId` pasa por
 * `requireParticipant`: quien no es participante recibe 404 (no se confirma que exista). La única
 * excepción son los métodos `admin*`, solo alcanzables desde `ChatAdminController` (rol ADMIN) y
 * siempre auditados. Ver `src/chat/AGENTS.md`.
 */
@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly socialService: SocialService,
    private readonly adminService: AdminService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
    private readonly realtime: ChatRealtimeService,
  ) {}

  // ───────────────────────── Conversaciones ─────────────────────────

  /** Obtiene o crea la conversación con `peerId`. Una conversación sin mensajes no se lista. */
  async open(meId: string, peerId: string): Promise<ConversationDto> {
    if (meId === peerId) throw new BadRequestException('No puedes escribirte a ti mismo');
    await this.assertAvailable(peerId);

    const [userAId, userBId] = orderedPair(meId, peerId);
    let conversation = await this.prisma.conversation.findUnique({
      where: { userAId_userBId: { userAId, userBId } },
    });
    if (!conversation) {
      const mutual = await this.socialService.areMutual(meId, peerId);
      try {
        conversation = await this.prisma.conversation.create({
          data: {
            userAId,
            userBId,
            status: mutual ? ConversationStatus.ACTIVE : ConversationStatus.PENDING,
            requesterId: mutual ? null : meId,
            participants: { create: [{ userId: meId }, { userId: peerId }] },
          },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        conversation = await this.prisma.conversation.findUniqueOrThrow({
          where: { userAId_userBId: { userAId, userBId } },
        });
      }
    }
    return (await this.toConversationDtos(meId, [conversation]))[0];
  }

  async getConversation(meId: string, conversationId: string): Promise<ConversationDto> {
    const conversation = await this.requireParticipant(meId, conversationId);
    return (await this.toConversationDtos(meId, [conversation]))[0];
  }

  async listConversations(
    meId: string,
    query: ConversationsQueryDto,
  ): Promise<CursorPage<ConversationDto>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const requests = query.box === 'requests';
    const conditions: Prisma.ConversationWhereInput[] = [
      { OR: [{ userAId: meId }, { userBId: meId }] },
      { lastMessageAt: { not: null } },
      requests
        ? { status: ConversationStatus.PENDING, requesterId: { not: meId } }
        : { OR: [{ status: ConversationStatus.ACTIVE }, { requesterId: meId }] },
    ];
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor, isPageCursor);
      const at = new Date(cursor.c);
      conditions.push({
        OR: [{ lastMessageAt: { lt: at } }, { lastMessageAt: at, id: { lt: cursor.id } }],
      });
    }
    const rows = await this.prisma.conversation.findMany({
      where: { AND: conditions },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.toConversationDtos(meId, page),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ c: last.lastMessageAt!.toISOString(), id: last.id })
          : null,
    };
  }

  async unreadCount(meId: string): Promise<ChatUnreadCountDto> {
    const [unread, requests] = await Promise.all([
      this.prisma.$queryRaw<{ count: number }[]>`
        SELECT COUNT(DISTINCT m."conversationId")::int AS count
        FROM messages m
        JOIN conversations c ON c.id = m."conversationId"
        JOIN conversation_participants p ON p."conversationId" = c.id AND p."userId" = ${meId}
        WHERE (c."userAId" = ${meId} OR c."userBId" = ${meId})
          AND (c.status = 'ACTIVE' OR c."requesterId" = ${meId})
          AND m."senderId" <> ${meId}
          AND m."deletedAt" IS NULL
          AND (p."lastReadAt" IS NULL OR m."createdAt" > p."lastReadAt")`,
      this.prisma.conversation.count({
        where: {
          OR: [{ userAId: meId }, { userBId: meId }],
          lastMessageAt: { not: null },
          status: ConversationStatus.PENDING,
          requesterId: { not: meId },
        },
      }),
    ]);
    return { count: unread[0]?.count ?? 0, requests };
  }

  async markRead(meId: string, conversationId: string): Promise<ReadDto> {
    const conversation = await this.requireParticipant(meId, conversationId);
    const lastReadAt = new Date();
    await this.prisma.conversationParticipant.updateMany({
      where: { conversationId, userId: meId },
      data: { lastReadAt },
    });
    await this.publish(async () => {
      const peerId = this.peerOf(conversation, meId);
      // El "Visto" no llega a un solicitante que aún espera (mismo criterio que `peerLastReadAt`).
      if (!this.isWaitingRequester(conversation, peerId)) {
        this.realtime.emitToUser(peerId, CHAT_EVENTS.CONVERSATION_READ, {
          conversationId,
          userId: meId,
          lastReadAt,
        });
      }
      await this.pushConversationTo(meId, conversation);
      await this.pushUnreadTo(meId);
    });
    return { lastReadAt };
  }

  /** Solo el receptor de una solicitud pendiente (o rechazada) puede aceptarla. */
  async accept(meId: string, conversationId: string): Promise<ConversationDto> {
    const conversation = await this.requireRecipientOfRequest(meId, conversationId);
    const updated = await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: { status: ConversationStatus.ACTIVE },
    });
    await this.publish(async () => {
      await this.pushConversation(updated, CHAT_EVENTS.REQUEST_ACCEPTED, updated.requesterId);
      await this.pushUnread(updated);
    });
    return (await this.toConversationDtos(meId, [updated]))[0];
  }

  /** Rechazo silencioso: el solicitante no recibe señal alguna. */
  async decline(meId: string, conversationId: string): Promise<{ ok: true }> {
    const conversation = await this.requireRecipientOfRequest(meId, conversationId);
    if (conversation.status !== ConversationStatus.PENDING) {
      throw new ConflictException('Esta solicitud ya fue resuelta');
    }
    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: { status: ConversationStatus.DECLINED },
    });
    // Rechazo silencioso: solo se entera quien rechazó (sus otros dispositivos). El solicitante
    // no recibe NINGÚN evento.
    await this.publish(async () => {
      this.realtime.emitToUser(meId, CHAT_EVENTS.REQUEST_DECLINED, { conversationId });
      await this.pushUnreadTo(meId);
    });
    return { ok: true };
  }

  // ───────────────────────── Mensajes ─────────────────────────

  async listMessages(
    meId: string,
    conversationId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<MessageDto>> {
    await this.requireParticipant(meId, conversationId);
    const rows = await this.pageMessages(conversationId, query);
    return {
      items: await Promise.all(rows.page.map((message) => this.toMessageDto(message))),
      nextCursor: rows.nextCursor,
    };
  }

  async presignImage(
    meId: string,
    conversationId: string,
    dto: PresignChatImageDto,
  ): Promise<PresignResponseDto> {
    const conversation = await this.requireParticipant(meId, conversationId);
    const peerId = this.peerOf(conversation, meId);
    await this.assertAvailable(peerId);
    await this.resolveStatusForSend(conversation, meId, peerId);
    if (!ALLOWED_IMAGE_MIMES.includes(dto.mimeType.toLowerCase())) {
      throw new BadRequestException('Solo se pueden enviar imágenes JPG, PNG, WEBP, GIF o HEIC');
    }
    if (dto.size > this.maxImageBytes()) {
      throw new PayloadTooLargeException(
        `La imagen supera el máximo de ${Math.floor(this.maxImageBytes() / BYTES_PER_MB)} MB`,
      );
    }
    const key = chatImageKey(meId, conversationId, dto.mimeType);
    const expiresIn = this.configService.get<number>('s3.signedUrlExpiresIn') ?? 300;
    const uploadUrl = await this.storage.getSignedUploadUrl(key, dto.mimeType, expiresIn);
    return { key, uploadUrl, expiresIn };
  }

  async send(meId: string, conversationId: string, dto: SendMessageDto): Promise<MessageDto> {
    const text = dto.text?.trim() ? dto.text.trim() : null;
    if (!text && !dto.imageKey) {
      throw new BadRequestException('El mensaje no puede estar vacío');
    }
    const conversation = await this.requireParticipant(meId, conversationId);
    const peerId = this.peerOf(conversation, meId);
    await this.assertAvailable(peerId);

    const next = await this.resolveStatusForSend(conversation, meId, peerId);
    if (dto.imageKey) await this.assertImageUploaded(meId, conversationId, dto.imageKey);

    const now = new Date();
    const [message, updatedConversation] = await this.prisma.$transaction([
      this.prisma.message.create({
        data: {
          conversationId,
          senderId: meId,
          body: text,
          imageKey: dto.imageKey ?? null,
          imageWidth: dto.imageKey ? (dto.imageWidth ?? null) : null,
          imageHeight: dto.imageKey ? (dto.imageHeight ?? null) : null,
          createdAt: now,
        },
      }),
      this.prisma.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: now, status: next.status, requesterId: next.requesterId },
      }),
      // Quien escribe ya "vio" la conversación hasta ahora.
      this.prisma.conversationParticipant.updateMany({
        where: { conversationId, userId: meId },
        data: { lastReadAt: now },
      }),
    ]);

    const event: MessageSentEvent = {
      messageId: message.id,
      conversationId,
      senderId: meId,
      recipientIds: [peerId],
    };
    this.eventEmitter.emit(DOMAIN_EVENTS.MESSAGE_SENT, event);
    const messageDto = await this.toMessageDto(message);
    await this.publish(async () => {
      const firstMessage = conversation.lastMessageAt === null;
      for (const userId of [conversation.userAId, conversation.userBId]) {
        this.realtime.emitToUser(userId, CHAT_EVENTS.MESSAGE_NEW, {
          conversationId,
          message: messageDto,
        });
      }
      await this.pushConversation(updatedConversation, null, null);
      if (firstMessage && updatedConversation.status === ConversationStatus.PENDING) {
        await this.pushConversationTo(peerId, updatedConversation, CHAT_EVENTS.REQUEST_NEW);
      }
      await this.pushUnread(updatedConversation);
    });
    return messageDto;
  }

  /** Borra (soft) un mensaje **propio**; el ajeno responde 404 para no confirmar que existe. */
  async deleteMessage(meId: string, messageId: string): Promise<DeletedMessageDto> {
    const message = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!message || message.senderId !== meId) throw new NotFoundException('Mensaje no encontrado');
    if (message.deletedAt) return { id: message.id, deletedAt: message.deletedAt };
    const deletedAt = new Date();
    await this.prisma.message.update({ where: { id: messageId }, data: { deletedAt } });
    await this.publish(async () => {
      const conversation = await this.prisma.conversation.findUnique({
        where: { id: message.conversationId },
      });
      if (!conversation) return;
      for (const userId of [conversation.userAId, conversation.userBId]) {
        this.realtime.emitToUser(userId, CHAT_EVENTS.MESSAGE_DELETED, {
          conversationId: message.conversationId,
          messageId: message.id,
          deletedAt,
        });
      }
      await this.pushConversation(conversation, null, null);
      await this.pushUnread(conversation);
    });
    return { id: message.id, deletedAt };
  }

  // ───────────────────────── Admin (solo lectura, auditado) ─────────────────────────

  async adminListConversations(
    adminId: string,
    userId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<AdminConversationDto>> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const owner = await this.usersService.getPublicViewsByIds([userId], adminId);
    if (!owner.has(userId)) throw new NotFoundException('Usuario no encontrado');

    const conditions: Prisma.ConversationWhereInput[] = [
      { OR: [{ userAId: userId }, { userBId: userId }] },
      { lastMessageAt: { not: null } },
    ];
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor, isPageCursor);
      const at = new Date(cursor.c);
      conditions.push({
        OR: [{ lastMessageAt: { lt: at } }, { lastMessageAt: at, id: { lt: cursor.id } }],
      });
    }
    // Se audita **cada** petición (el cursor es manipulable: no puede ser un atajo sin rastro).
    await this.adminService.recordChatView(adminId, 'USER', userId, {
      page: query.cursor ? 'next' : 'first',
    });
    const rows = await this.prisma.conversation.findMany({
      where: { AND: conditions },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const views = await this.usersService.getPublicViewsByIds(
      page.flatMap((c) => [c.userAId, c.userBId]),
      adminId,
    );
    const last = page[page.length - 1];
    return {
      items: page.map((c) => ({
        id: c.id,
        status: c.status,
        lastMessageAt: c.lastMessageAt,
        participants: [c.userAId, c.userBId].flatMap((id) => views.get(id) ?? []),
      })),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ c: last.lastMessageAt!.toISOString(), id: last.id })
          : null,
    };
  }

  async adminListMessages(
    adminId: string,
    conversationId: string,
    query: CursorPaginationDto,
  ): Promise<CursorPage<AdminMessageDto>> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
    });
    if (!conversation) throw new NotFoundException('Conversación no encontrada');
    await this.adminService.recordChatView(adminId, 'CONVERSATION', conversationId, {
      participants: [conversation.userAId, conversation.userBId],
      page: query.cursor ? 'next' : 'first',
    });
    const { page, nextCursor } = await this.pageMessages(conversationId, query);
    const items = await Promise.all(
      page.map(async (message): Promise<AdminMessageDto> => {
        const base = await this.toMessageDto(message, true);
        return { ...base, deletedAt: message.deletedAt };
      }),
    );
    return { items, nextCursor };
  }

  // ───────────────────────── Tiempo real ─────────────────────────

  /** Para el gateway: misma regla que REST (404 si no eres participante). */
  async assertParticipant(userId: string, conversationId: string): Promise<void> {
    await this.requireParticipant(userId, conversationId);
  }

  /**
   * ¿Se le muestra a la otra parte que `userId` está escribiendo? No, si la otra parte es un
   * solicitante que aún espera: sería una señal de lectura que el rechazo silencioso no permite.
   */
  async getTypingAudience(userId: string, conversationId: string): Promise<{ deliver: boolean }> {
    const conversation = await this.requireParticipant(userId, conversationId);
    return { deliver: !this.isWaitingRequester(conversation, this.peerOf(conversation, userId)) };
  }

  /** `userId` envió una solicitud con mensajes y el otro no la ha aceptado. */
  private isWaitingRequester(conversation: Conversation, userId: string): boolean {
    return (
      conversation.status !== ConversationStatus.ACTIVE &&
      conversation.requesterId === userId &&
      conversation.lastMessageAt !== null
    );
  }

  /** Un fallo de tiempo real nunca rompe la petición REST que ya se completó. */
  private async publish(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.warn(`No se pudo publicar por socket: ${String(error)}`);
    }
  }

  /** `conversation:updated` a cada participante con SU vista; `alias` extra solo a `aliasTo`. */
  private async pushConversation(
    conversation: Conversation,
    alias: string | null,
    aliasTo: string | null,
  ): Promise<void> {
    for (const userId of [conversation.userAId, conversation.userBId]) {
      await this.pushConversationTo(
        userId,
        conversation,
        alias && userId === aliasTo ? alias : undefined,
      );
    }
  }

  private async pushConversationTo(
    userId: string,
    conversation: Conversation,
    alias?: string,
  ): Promise<void> {
    const [dto] = await this.toConversationDtos(userId, [conversation]);
    if (!dto) return;
    this.realtime.emitToUser(userId, CHAT_EVENTS.CONVERSATION_UPDATED, { conversation: dto });
    if (alias) this.realtime.emitToUser(userId, alias, { conversation: dto });
  }

  private async pushUnread(conversation: Conversation): Promise<void> {
    for (const userId of [conversation.userAId, conversation.userBId]) {
      await this.pushUnreadTo(userId);
    }
  }

  private async pushUnreadTo(userId: string): Promise<void> {
    this.realtime.emitToUser(userId, CHAT_EVENTS.UNREAD_COUNT, await this.unreadCount(userId));
  }

  // ───────────────────────── Internos ─────────────────────────

  // -------------------------------------------------------------------------------------------
  // Moderación (admin etapa 2). El chat es privado: solo el reporte guarda una copia.
  // -------------------------------------------------------------------------------------------

  /**
   * Valida que `reporterId` participa en la conversación del mensaje y que el mensaje es de la
   * otra persona; devuelve el remitente y una copia del mensaje con sus 3 anteriores.
   */
  async getReportableMessage(
    messageId: string,
    reporterId: string,
  ): Promise<{ senderId: string; conversationId: string; snapshot: Prisma.InputJsonObject }> {
    const message = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!message) throw new NotFoundException('Mensaje no encontrado');
    await this.requireParticipant(reporterId, message.conversationId);
    if (message.senderId === reporterId || message.deletedAt || message.hiddenAt) {
      throw new NotFoundException('Mensaje no encontrado');
    }
    const before = await this.prisma.message.findMany({
      where: {
        conversationId: message.conversationId,
        deletedAt: null,
        createdAt: { lte: message.createdAt },
        id: { not: message.id },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 3,
    });
    const line = (m: Message) => ({
      senderId: m.senderId,
      text: m.body?.slice(0, 500) ?? null,
      hasImage: m.imageKey !== null,
      at: m.createdAt.toISOString(),
    });
    return {
      senderId: message.senderId,
      conversationId: message.conversationId,
      snapshot: { message: line(message), context: before.reverse().map(line) },
    };
  }

  async findMessageModerationRef(
    messageId: string,
  ): Promise<{ id: string; senderId: string; hiddenAt: Date | null } | null> {
    return this.prisma.message.findUnique({
      where: { id: messageId },
      select: { id: true, senderId: true, hiddenAt: true },
    });
  }

  /** Oculta (`reason`) o muestra (`null`) un mensaje: para los dos participantes se ve como eliminado. */
  async setMessageHidden(messageId: string, reason: string | null): Promise<void> {
    await this.prisma.message.update({
      where: { id: messageId },
      data:
        reason === null
          ? { hiddenAt: null, hiddenReason: null }
          : { hiddenAt: new Date(), hiddenReason: reason },
    });
    if (reason === null) return;
    await this.publish(async () => {
      const message = await this.prisma.message.findUnique({ where: { id: messageId } });
      if (!message) return;
      const conversation = await this.prisma.conversation.findUnique({
        where: { id: message.conversationId },
      });
      if (!conversation) return;
      for (const userId of [conversation.userAId, conversation.userBId]) {
        this.realtime.emitToUser(userId, CHAT_EVENTS.MESSAGE_DELETED, {
          conversationId: conversation.id,
          messageId,
          deletedAt: message.hiddenAt ?? new Date(),
        });
      }
      await this.pushConversation(conversation, null, null);
    });
  }

  private peerOf(conversation: Conversation, meId: string): string {
    return conversation.userAId === meId ? conversation.userBId : conversation.userAId;
  }

  /** 404 si no existe **o** si `meId` no es participante: nunca se distingue un caso del otro. */
  private async requireParticipant(meId: string, conversationId: string): Promise<Conversation> {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, OR: [{ userAId: meId }, { userBId: meId }] },
    });
    if (!conversation) throw new NotFoundException('Conversación no encontrada');
    return conversation;
  }

  private async requireRecipientOfRequest(
    meId: string,
    conversationId: string,
  ): Promise<Conversation> {
    const conversation = await this.requireParticipant(meId, conversationId);
    const isRecipient =
      conversation.lastMessageAt !== null &&
      conversation.status !== ConversationStatus.ACTIVE &&
      conversation.requesterId !== null &&
      conversation.requesterId !== meId;
    if (!isRecipient) throw new ConflictException('No hay una solicitud que resolver');
    return conversation;
  }

  /** El otro debe ser una cuenta en pie (no suspendida, baneada ni sin verificar). */
  private async assertAvailable(userId: string): Promise<void> {
    const active = await this.usersService.filterActiveUserIds([userId]);
    if (!active.has(userId)) throw new NotFoundException(UNAVAILABLE);
  }

  /**
   * Política de envío. Sin mensajes todavía: el estado nace del follow mutuo (ACTIVE) o de una
   * solicitud mía (PENDING). Con solicitud abierta: el solicitante manda **un** mensaje y espera;
   * el receptor que responde la acepta; un follow mutuo posterior la vuelve ACTIVE.
   */
  private async resolveStatusForSend(
    conversation: Conversation,
    meId: string,
    peerId: string,
  ): Promise<{ status: ConversationStatus; requesterId: string | null }> {
    const keep = { status: conversation.status, requesterId: conversation.requesterId };
    const empty = conversation.lastMessageAt === null;
    if (!empty && conversation.status === ConversationStatus.ACTIVE) return keep;

    const mutual = await this.socialService.areMutual(meId, peerId);
    if (mutual) return { status: ConversationStatus.ACTIVE, requesterId: conversation.requesterId };
    if (empty) return { status: ConversationStatus.PENDING, requesterId: meId };

    if (conversation.requesterId === meId) {
      throw new ConflictException('Podrás escribir cuando acepte tu solicitud de mensaje');
    }
    return { status: ConversationStatus.ACTIVE, requesterId: conversation.requesterId };
  }

  private maxImageBytes(): number {
    return this.configService.get<number>('uploads.maxImageMb')! * BYTES_PER_MB;
  }

  private async assertImageUploaded(
    meId: string,
    conversationId: string,
    key: string,
  ): Promise<void> {
    if (!key.startsWith(chatImagePrefix(meId, conversationId))) {
      throw new BadRequestException('La imagen no corresponde a esta conversación');
    }
    const uploaded = await this.storage.headObject(key);
    if (!uploaded) {
      throw new NotFoundException('La imagen todavía no llegó a S3; súbela antes de enviar');
    }
    if (uploaded.size > this.maxImageBytes()) {
      await this.storage.delete(key);
      throw new PayloadTooLargeException('La imagen supera el tamaño máximo permitido');
    }
  }

  private async pageMessages(
    conversationId: string,
    query: CursorPaginationDto,
  ): Promise<{ page: Message[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const where: Prisma.MessageWhereInput = { conversationId };
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor, isPageCursor);
      const at = new Date(cursor.c);
      where.OR = [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: cursor.id } }];
    }
    const rows = await this.prisma.message.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      page,
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id })
          : null,
    };
  }

  /** `reveal` (solo admin) deja ver el contenido de un mensaje eliminado. */
  private async toMessageDto(message: Message, reveal = false): Promise<MessageDto> {
    const hidden = (message.deletedAt !== null || !!message.hiddenAt) && !reveal;
    let image: MessageDto['image'] = null;
    if (message.imageKey && !hidden) {
      const signed = await this.storage.getSignedDownload(message.imageKey);
      image = {
        url: signed.url,
        expiresAt: signed.expiresAt,
        width: message.imageWidth,
        height: message.imageHeight,
      };
    }
    return {
      id: message.id,
      conversationId: message.conversationId,
      senderId: message.senderId,
      text: hidden ? null : message.body,
      image,
      deleted: message.deletedAt !== null || !!message.hiddenAt,
      createdAt: message.createdAt,
    };
  }

  /** Arma la vista de varias conversaciones de golpe (sin consultas por fila). */
  private async toConversationDtos(
    meId: string,
    conversations: Conversation[],
  ): Promise<ConversationDto[]> {
    if (conversations.length === 0) return [];
    const ids = conversations.map((c) => c.id);
    const peerIds = conversations.map((c) => this.peerOf(c, meId));

    const [views, active, lastMessages, peerParts, unread] = await Promise.all([
      this.usersService.getPublicViewsByIds(peerIds, meId),
      this.usersService.filterActiveUserIds(peerIds),
      // Uno por conversación con el índice (conversationId, createdAt, id): `distinct` de Prisma
      // se resuelve en memoria y traería todos los mensajes.
      Promise.all(
        ids.map((conversationId) =>
          this.prisma.message.findFirst({
            where: { conversationId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
        ),
      ),
      this.prisma.conversationParticipant.findMany({
        where: { conversationId: { in: ids }, userId: { in: peerIds } },
        select: { conversationId: true, lastReadAt: true },
      }),
      this.prisma.$queryRaw<{ conversationId: string; count: number }[]>`
        SELECT m."conversationId", COUNT(*)::int AS count
        FROM messages m
        JOIN conversation_participants p ON p."conversationId" = m."conversationId" AND p."userId" = ${meId}
        WHERE m."conversationId" IN (${Prisma.join(ids)})
          AND m."senderId" <> ${meId}
          AND m."deletedAt" IS NULL
          AND (p."lastReadAt" IS NULL OR m."createdAt" > p."lastReadAt")
        GROUP BY m."conversationId"`,
    ]);
    const lastBy = new Map(
      lastMessages.flatMap((m) => (m ? [[m.conversationId, m] as const] : [])),
    );
    const readBy = new Map(peerParts.map((p) => [p.conversationId, p.lastReadAt]));
    const unreadBy = new Map(unread.map((u) => [u.conversationId, u.count]));

    const dtos: ConversationDto[] = [];
    for (const conversation of conversations) {
      const peerId = this.peerOf(conversation, meId);
      const peer = views.get(peerId);
      if (!peer) continue;
      const hasMessages = conversation.lastMessageAt !== null;
      const requestedByMe = conversation.requesterId === meId;
      const open = conversation.status !== ConversationStatus.ACTIVE;
      // Una conversación vacía no es solicitud: no delata que alguien abrió el chat.
      const isRequest =
        hasMessages &&
        conversation.status === ConversationStatus.PENDING &&
        conversation.requesterId !== null &&
        !requestedByMe;
      const waiting = requestedByMe && open;
      let canSend = active.has(peerId);
      if (canSend && open && requestedByMe && conversation.lastMessageAt !== null) {
        // Esperando respuesta: solo se vuelve a poder escribir si ya hay follow mutuo.
        canSend = await this.socialService.areMutual(meId, peerId);
      }
      const last = lastBy.get(conversation.id);
      dtos.push({
        id: conversation.id,
        // Rechazo silencioso: el solicitante sigue viendo PENDING y no ve cuándo leyó el otro.
        status:
          waiting && conversation.status === ConversationStatus.DECLINED
            ? ConversationStatus.PENDING
            : conversation.status,
        isRequest,
        requestedByMe: waiting && hasMessages,
        peer,
        lastMessage: last ? this.toLastMessage(last) : null,
        unreadCount: unreadBy.get(conversation.id) ?? 0,
        peerLastReadAt: waiting ? null : (readBy.get(conversation.id) ?? null),
        lastMessageAt: conversation.lastMessageAt,
        canSend,
      });
    }
    return dtos;
  }

  private toLastMessage(message: Message): LastMessageDto {
    const deleted = message.deletedAt !== null || !!message.hiddenAt;
    return {
      id: message.id,
      senderId: message.senderId,
      text: deleted ? null : previewOf(message.body),
      hasImage: !deleted && message.imageKey !== null,
      deleted,
      createdAt: message.createdAt,
    };
  }
}
