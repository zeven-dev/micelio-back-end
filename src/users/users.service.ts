import {
  ConflictException,
  forwardRef,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AccountStatus,
  AccountType,
  FeedLayout,
  PostKind,
  Prisma,
  Role,
  User,
} from '@prisma/client';
import { BYTES_PER_MB } from '../files/utils/file-type.util';
import { PostsService } from '../posts/posts.service';
import { PrismaService } from '../prisma/prisma.service';
import { SocialGraphInfo, SocialService } from '../social/social.service';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.service';
import { ProfileImageKind, profileImageKey, profileImagePrefix } from '../storage/storage-keys';
import { ConfirmAvatarDto } from './dto/confirm-avatar.dto';
import { PresignAvatarDto } from './dto/presign-avatar.dto';
import { PresignAvatarResponseDto } from './dto/presign-avatar-response.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UserAccountsService } from './user-accounts.service';
import { buildUserSearchText, escapeLike, normalizeSearch } from './utils/search-text.util';

/** Decisión de Juan (2026-12): el username se puede cambiar una vez cada 15 días. */
export const USERNAME_CHANGE_COOLDOWN_DAYS = 15;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Desde cuándo se puede volver a cambiar el username; `null` = ya se puede. */
export function usernameChangeAvailableAt(changedAt: Date | null, now = new Date()): Date | null {
  if (!changedAt) return null;
  const availableAt = new Date(changedAt.getTime() + USERNAME_CHANGE_COOLDOWN_DAYS * DAY_MS);
  return availableAt > now ? availableAt : null;
}

const PROFILE_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Las dos imágenes de perfil (avatar y portada) comparten camino de subida y solo se diferencian
 * en estos cuatro datos. El mensaje de error usa `label` como sujeto de la frase, así que
 * incluye el artículo ("El avatar", "La portada") — así los textos existentes no cambian.
 */
interface ProfileImageSpec {
  readonly kind: ProfileImageKind;
  readonly column: 'avatarKey' | 'bannerKey';
  readonly maxMbConfigKey: string;
  readonly label: string;
}

const AVATAR_IMAGE: ProfileImageSpec = {
  kind: 'avatar',
  column: 'avatarKey',
  maxMbConfigKey: 'uploads.maxAvatarMb',
  label: 'El avatar',
};

const BANNER_IMAGE: ProfileImageSpec = {
  kind: 'banner',
  column: 'bannerKey',
  maxMbConfigKey: 'uploads.maxBannerMb',
  label: 'La portada',
};

export interface CreateUserData {
  email: string;
  passwordHash: string;
  name: string;
  username: string;
  cedula: string;
}

export class FeedSettingsView {
  @ApiProperty({ enum: FeedLayout })
  layout: FeedLayout;

  @ApiProperty()
  columns: number;

  @ApiProperty()
  gap: number;
}

export class UserPublicView {
  @ApiProperty()
  id: string;

  @ApiProperty()
  username: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true, type: String })
  avatarUrl: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Portada de la cabecera de perfil (Fase 4.5). `null` si el usuario no subió ninguna: ' +
      'el cliente pinta su propia superficie, no una imagen de relleno.',
  })
  bannerUrl: string | null;

  @ApiProperty()
  isPublic: boolean;

  @ApiProperty({
    enum: AccountType,
    nullable: true,
    description:
      'Tipo de usuario (etiqueta pública del perfil y color del verificado). `null` = sin tipo. ' +
      'Un tipo que espera aprobación del admin no aparece aquí hasta aprobarse.',
  })
  accountType: AccountType | null;

  @ApiProperty({
    description: 'Tiene un verificado vigente (suscripción o regalo del admin).',
  })
  isVerified: boolean;

  @ApiProperty({
    description:
      'Publicaciones (`kind: MEDIA`) del usuario. Visible también en la vista limitada de un ' +
      'perfil privado: dice cuánto hay, no qué hay.',
  })
  postsCount: number;

  @ApiProperty({
    description: 'Notas (`kind: NOTE`, Fase 4.6) del usuario. Misma visibilidad que `postsCount`.',
  })
  notesCount: number;

  @ApiProperty()
  followersCount: number;

  @ApiProperty()
  followingCount: number;

  @ApiProperty()
  viewerFollows: boolean;

  @ApiProperty()
  followsViewer: boolean;

  @ApiPropertyOptional({ nullable: true, type: String })
  bio?: string | null;

  @ApiPropertyOptional({ type: () => FeedSettingsView })
  feedSettings?: FeedSettingsView;
}

export class MeView extends UserPublicView {
  @ApiProperty()
  email: string;

  @ApiProperty({ enum: Role })
  role: Role;

  @ApiProperty({
    enum: AccountType,
    nullable: true,
    description:
      'Tipo pedido que espera aprobación del admin (`TEACHER`, `DIRECTIVE`, `INSTITUTION`). ' +
      '`null` si no hay solicitud pendiente.',
  })
  requestedAccountType: AccountType | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Desde cuándo se puede volver a cambiar el username (espera de 15 días tras cada cambio). ' +
      '`null` = ya se puede cambiar.',
  })
  usernameChangeAvailableAt: string | null;
}

/**
 * Cuenta en pie: `ACTIVE`, o `SUSPENDED` con la suspensión ya vencida (mismo criterio que
 * `effectiveStatus`). `BANNED` nunca. Con correo confirmado: sin él la cuenta no puede iniciar
 * sesión, así que no tiene presencia pública.
 */
function activeAccountWhere(now: Date = new Date()): Prisma.UserWhereInput {
  return {
    emailVerifiedAt: { not: null },
    OR: [
      { status: AccountStatus.ACTIVE },
      { status: AccountStatus.SUSPENDED, suspendedUntil: { lte: now } },
    ],
  };
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storageService: StorageService,
    // El grafo social (conteos, follows, regla de visibilidad) vive en `social`; `users` solo
    // lo consume. Ver la nota de `forwardRef` en `SocialService`.
    @Inject(forwardRef(() => SocialService)) private readonly socialService: SocialService,
    // El conteo de publicaciones del perfil (Fase 4.5) es un dato de `posts`: se pide por
    // servicio público, nunca contando su tabla desde aquí (regla 7). El ciclo que esto crea es
    // el mismo caso que `social` y está documentado en `ARCHITECTURE.md` (desviación 5).
    @Inject(forwardRef(() => PostsService)) private readonly postsService: PostsService,
    private readonly accounts: UserAccountsService,
  ) {}

  findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  findById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  findByUsername(username: string) {
    return this.prisma.user.findUnique({ where: { username } });
  }

  findByCedula(cedula: string) {
    return this.prisma.user.findUnique({ where: { cedula } });
  }

  create(data: CreateUserData) {
    return this.prisma.user.create({
      data: { ...data, searchText: buildUserSearchText(data.username, data.name) },
    });
  }

  /** El dueño probó que el correo es suyo (código de verificación o de restablecimiento). */
  markEmailVerified(id: string) {
    return this.prisma.user.update({ where: { id }, data: { emailVerifiedAt: new Date() } });
  }

  updatePasswordHash(id: string, passwordHash: string) {
    return this.prisma.user.update({ where: { id }, data: { passwordHash } });
  }

  async getMe(userId: string): Promise<MeView> {
    const user = await this.requireById(userId);
    const publicView = await this.buildView(user, userId);
    return this.toMe(user, publicView);
  }

  async updateMe(userId: string, dto: UpdateMeDto): Promise<MeView> {
    const current = await this.requireById(userId);
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        name: dto.name,
        ...(dto.name !== undefined
          ? { searchText: buildUserSearchText(current.username, dto.name) }
          : {}),
        bio: dto.bio,
        isPublic: dto.isPublic,
        // `feedSettings` es parcial dentro de parcial: las claves ausentes quedan como estaban
        // (`undefined` no escribe en Prisma).
        feedLayout: dto.feedSettings?.layout,
        feedColumns: dto.feedSettings?.columns,
        feedGap: dto.feedSettings?.gap,
      },
    });
    const publicView = await this.buildView(updated, userId);
    return this.toMe(updated, publicView);
  }

  /**
   * Cambia el username (`PATCH /api/users/me/username`). Una vez cada 15 días: el primer cambio
   * tras el registro siempre se permite. El username viejo queda libre en el acto (los links
   * viejos `/u/<viejo>` dejan de funcionar; no hay redirección).
   */
  async changeUsername(userId: string, username: string): Promise<MeView> {
    const user = await this.requireById(userId);
    if (user.username === username) return this.getMe(userId);

    const availableAt = usernameChangeAvailableAt(user.usernameChangedAt);
    if (availableAt) {
      throw new ForbiddenException({
        message: `Podrás volver a cambiar tu username el ${availableAt.toLocaleDateString('es-CO', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: 'America/Bogota',
        })}.`,
        code: 'USERNAME_CHANGE_COOLDOWN',
        availableAt: availableAt.toISOString(),
      });
    }

    const taken = await this.prisma.user.findUnique({ where: { username } });
    if (taken) {
      throw new ConflictException({
        message: 'Ese username ya está en uso',
        code: 'USERNAME_TAKEN',
      });
    }

    try {
      const updated = await this.prisma.user.update({
        where: { id: userId },
        data: {
          username,
          usernameChangedAt: new Date(),
          searchText: buildUserSearchText(username, user.name),
        },
      });
      const publicView = await this.buildView(updated, userId);
      return this.toMe(updated, publicView);
    } catch (error) {
      // Carrera con otro registro/cambio que tomó el mismo username entre el chequeo y el update.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          message: 'Ese username ya está en uso',
          code: 'USERNAME_TAKEN',
        });
      }
      throw error;
    }
  }

  presignAvatar(userId: string, dto: PresignAvatarDto): Promise<PresignAvatarResponseDto> {
    return this.presignProfileImage(AVATAR_IMAGE, userId, dto);
  }

  updateAvatar(userId: string, dto: ConfirmAvatarDto): Promise<MeView> {
    return this.confirmProfileImage(AVATAR_IMAGE, userId, dto);
  }

  presignBanner(userId: string, dto: PresignAvatarDto): Promise<PresignAvatarResponseDto> {
    return this.presignProfileImage(BANNER_IMAGE, userId, dto);
  }

  updateBanner(userId: string, dto: ConfirmAvatarDto): Promise<MeView> {
    return this.confirmProfileImage(BANNER_IMAGE, userId, dto);
  }

  /**
   * Quitar la portada es un estado válido y querido (el avatar no tiene equivalente porque
   * siempre hay uno por defecto en la UI). Idempotente: sin portada, no hace nada y responde el
   * mismo `Me`.
   */
  async removeBanner(userId: string): Promise<MeView> {
    const user = await this.requireById(userId);
    if (!user.bannerKey) {
      return this.getMe(userId);
    }
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { bannerKey: null },
    });
    await this.deletePreviousImage(user.bannerKey, BANNER_IMAGE);
    const publicView = await this.buildView(updated, userId);
    return this.toMe(updated, publicView);
  }

  /**
   * Presign de una imagen de perfil (avatar o portada). Ambas siguen el mismo camino de la Fase
   * 0.5 —presign, PUT directo a S3, confirm— y se diferencian solo en prefijo, tope de peso y
   * columna; tenerlo escrito dos veces era la forma segura de que se desviaran con el tiempo.
   */
  private async presignProfileImage(
    image: ProfileImageSpec,
    userId: string,
    dto: PresignAvatarDto,
  ): Promise<PresignAvatarResponseDto> {
    if (!PROFILE_IMAGE_MIME_TYPES.includes(dto.mimeType)) {
      throw new UnsupportedMediaTypeException(
        `${image.label} debe ser una imagen JPEG, PNG o WEBP`,
      );
    }
    // Cada imagen de perfil tiene su propio tope (`UPLOAD_MAX_AVATAR_MB` /
    // `UPLOAD_MAX_BANNER_MB`), distinto del de una imagen de biblioteca: el avatar se muestra en
    // miniatura y la portada es ancha, ninguna necesita el peso de una obra publicada.
    const maxBytes = this.maxBytesFor(image);
    if (dto.size > maxBytes) {
      throw new PayloadTooLargeException(
        `${image.label} supera el tamaño máximo de ${Math.floor(maxBytes / BYTES_PER_MB)} MB`,
      );
    }

    const key = profileImageKey(userId, image.kind, dto.mimeType);
    const expiresIn = this.configService.get<number>('s3.signedUrlExpiresIn') ?? 300;
    const uploadUrl = await this.storageService.getSignedUploadUrl(key, dto.mimeType, expiresIn);

    return { key, uploadUrl, expiresIn };
  }

  private async confirmProfileImage(
    image: ProfileImageSpec,
    userId: string,
    dto: ConfirmAvatarDto,
  ): Promise<MeView> {
    const expectedPrefix = profileImagePrefix(userId, image.kind);
    if (!dto.key.startsWith(expectedPrefix)) {
      throw new ForbiddenException('La key subida no corresponde a este usuario');
    }

    const uploaded = await this.storageService.headObject(dto.key);
    if (!uploaded) {
      throw new NotFoundException(
        `${image.label} todavía no llegó a S3; sube el binario antes de confirmar`,
      );
    }

    // La URL prefirmada no impone tamaño: el `size` del presign era una promesa del cliente.
    // El tamaño real solo lo sabe S3, y una imagen pasada de peso se borra en vez de quedar
    // huérfana en el bucket.
    const maxBytes = this.maxBytesFor(image);
    if (uploaded.size > maxBytes) {
      await this.storageService.delete(dto.key);
      throw new PayloadTooLargeException(
        `${image.label} supera el tamaño máximo de ${Math.floor(maxBytes / BYTES_PER_MB)} MB`,
      );
    }

    const user = await this.requireById(userId);
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { [image.column]: dto.key },
    });
    await this.deletePreviousImage(user[image.column], image);

    const publicView = await this.buildView(updated, userId);
    return this.toMe(updated, publicView);
  }

  /**
   * La imagen nueva ya está guardada y referenciada: borrar la anterior es limpieza, no parte
   * del cambio. Si S3 falla aquí, se registra y se deja la key huérfana en vez de responder 500
   * sobre una actualización que sí se aplicó.
   */
  private async deletePreviousImage(key: string | null, image: ProfileImageSpec): Promise<void> {
    if (!key) return;
    try {
      await this.storageService.delete(key);
    } catch (error) {
      this.logger.warn(
        `No se pudo borrar ${image.label.toLowerCase()} anterior (${key}): ${String(error)}`,
      );
    }
  }

  private maxBytesFor(image: ProfileImageSpec): number {
    return this.configService.get<number>(image.maxMbConfigKey)! * BYTES_PER_MB;
  }

  /**
   * `viewerId` es opcional: la ruta es `@OptionalAuth()` porque los perfiles se comparten por
   * link. Un visitante sin sesión nunca es el dueño, así que solo ve perfiles públicos.
   */
  async getPublicProfile(username: string, viewerId?: string): Promise<UserPublicView> {
    const user = await this.findByUsername(username);
    // Una cuenta cerrada por su dueño está oculta de inmediato: igual que si no existiera.
    if (!user || user.status === AccountStatus.CLOSED) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return this.buildView(user, viewerId);
  }

  /**
   * ¿Puede `viewerId` ver el contenido de `ownerId`? La **decisión** vive en `social`
   * (`canView`: el dueño, un perfil público, o follow mutuo); aquí solo se carga el dueño,
   * que es el dato de este dominio.
   */
  async canViewContentOf(ownerId: string, viewerId?: string): Promise<boolean> {
    if (viewerId !== undefined && viewerId === ownerId) {
      return true;
    }
    const owner = await this.prisma.user.findUnique({
      where: { id: ownerId },
      select: { id: true, isPublic: true, status: true },
    });
    // Cuenta cerrada por su dueño: su contenido no se ve en ninguna superficie.
    if (!owner || owner.status === AccountStatus.CLOSED) return false;
    return this.socialService.canView(owner, viewerId);
  }

  /** De estos ids, los que son cuentas en pie (no suspendidas vigentes, ni baneadas). */
  async filterActiveUserIds(ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: unique }, ...activeAccountWhere() },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /** De estos ids, los que no son una cuenta cerrada por su dueño (las listas sociales los ocultan). */
  async filterOpenUserIds(ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: unique }, status: { not: AccountStatus.CLOSED } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /** De un conjunto de usuarios, cuáles son públicos. Lo usa el home feed para su stream S. */
  async filterPublicIds(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, isPublic: true, status: { not: AccountStatus.CLOSED } },
      select: { id: true },
    });
    return users.map((user) => user.id);
  }

  /**
   * Ids de perfiles públicos, excluyendo los que se pasen. Alimenta el stream de descubrimiento
   * del home feed. *Límite conocido:* trae todos los ids públicos; a partir de unos miles de
   * usuarios habrá que denormalizar `isPublic` en `Post` o materializar el stream (anotado en
   * `docs/STATUS.md`), porque `posts` no puede unir con la tabla `users` (regla 7).
   */
  async findPublicUserIds(excludeIds: string[]): Promise<string[]> {
    const users = await this.prisma.user.findMany({
      where: {
        isPublic: true,
        ...activeAccountWhere(),
        ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
      },
      select: { id: true },
    });
    return users.map((user) => user.id);
  }

  /**
   * Autores cuyo contenido puede ver `viewerId` y que además están en pie (ni suspendidos ni
   * baneados): perfiles públicos, follows mutuos y el propio viewer. Es **la** lista que filtra
   * la búsqueda de publicaciones y notas — nada fuera de ella puede aparecer en un resultado.
   */
  async findVisibleAuthorIds(viewerId: string): Promise<string[]> {
    const [publicIds, mutualIds] = await Promise.all([
      this.findPublicUserIds([]),
      this.socialService.getMutualIds(viewerId),
    ]);
    const activeMutual =
      mutualIds.length === 0
        ? []
        : (
            await this.prisma.user.findMany({
              where: { id: { in: mutualIds }, ...activeAccountWhere() },
              select: { id: true },
            })
          ).map((user) => user.id);
    return [...new Set([viewerId, ...publicIds, ...activeMutual])];
  }

  /**
   * Búsqueda de cuentas (`GET /api/search?type=users`). Devuelve **ids ya ordenados**; quien
   * llama arma el `UserPublic`. Solo cuentas activas con correo confirmado (las demás no pueden
   * iniciar sesión ni tienen presencia pública). Los perfiles privados aparecen: su vista
   * limitada (username, nombre, avatar) ya es pública. Orden: username exacto, prefijo de
   * username, prefijo de nombre/palabra, y el resto; luego más seguidores y por último username.
   * `q` se normaliza igual que `User.searchText` y se escapa para `LIKE`.
   */
  async searchUserIds(q: string, limit: number, offset: number): Promise<string[]> {
    const rows = await this.queryUserMatches(q, limit, offset);
    return rows.map((row) => row.id);
  }

  /**
   * Como `searchUserIds`, pero devuelve además el **nivel textual** de cada coincidencia (0 =
   * username exacto … 3 = contiene), ya ordenadas por nivel, seguidores y username. Lo usa
   * `search` para reordenar por afinidad **dentro** de cada nivel (nunca entre niveles).
   */
  async searchUserMatches(q: string, limit: number): Promise<{ id: string; tier: number }[]> {
    const rows = await this.queryUserMatches(q, limit, 0);
    return rows.map((row) => ({ id: row.id, tier: Number(row.tier) }));
  }

  private async queryUserMatches(
    q: string,
    limit: number,
    offset: number,
  ): Promise<{ id: string; tier: number }[]> {
    const term = normalizeSearch(q);
    if (term.length === 0) return [];
    const like = escapeLike(term);
    const now = new Date();
    return this.prisma.$queryRaw<{ id: string; tier: number }[]>`
      SELECT u."id",
        CASE
          WHEN lower(u."username") = ${term} THEN 0
          WHEN lower(u."username") LIKE ${`${like}%`} THEN 1
          WHEN u."searchText" LIKE ${`${like}%`}
            OR u."searchText" LIKE ${`% ${like}%`} THEN 2
          ELSE 3
        END AS "tier"
      FROM "users" u
      WHERE u."emailVerifiedAt" IS NOT NULL
        AND (
          u."status" = ${AccountStatus.ACTIVE}::"AccountStatus"
          OR (u."status" = ${AccountStatus.SUSPENDED}::"AccountStatus"
              AND u."suspendedUntil" IS NOT NULL AND u."suspendedUntil" <= ${now})
        )
        AND u."searchText" LIKE ${`%${like}%`}
      ORDER BY
        "tier",
        (SELECT COUNT(*) FROM "follows" f WHERE f."followedId" = u."id") DESC,
        u."username" ASC
      LIMIT ${limit} OFFSET ${offset}
    `;
  }

  /**
   * `UserPublic` de varios usuarios de una sola vez, indexado por id. Lo usan los módulos que
   * embeben autores en sus respuestas (`posts`) sin consultar la tabla `users` por su cuenta.
   */
  async getPublicViewsByIds(
    ids: string[],
    viewerId?: string,
  ): Promise<Map<string, UserPublicView>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();

    const users = await this.prisma.user.findMany({ where: { id: { in: unique } } });
    const userIds = users.map((user) => user.id);
    // Un solo viaje al grafo y uno solo al conteo de publicaciones/notas para todos los usuarios
    // de la página, no dos consultas por cada uno.
    const [graph, postCounts, noteCounts, verified] = await Promise.all([
      this.socialService.getGraphInfoFor(userIds, viewerId),
      this.postsService.countByAuthorIds(userIds, PostKind.MEDIA),
      this.postsService.countByAuthorIds(userIds, PostKind.NOTE, viewerId),
      this.accounts.verifiedUserIds(userIds),
    ]);
    const views = await Promise.all(
      users.map(
        async (user) =>
          [
            user.id,
            await this.buildView(
              user,
              viewerId,
              graph.get(user.id),
              postCounts.get(user.id) ?? 0,
              noteCounts.get(user.id) ?? 0,
              verified.has(user.id),
            ),
          ] as const,
      ),
    );
    return new Map(views);
  }

  /**
   * `UserPublic` de un usuario: datos del perfil + lo que aporta el grafo social, y la vista
   * extendida (bio y ajustes de feed) solo para quien puede ver su contenido — la decisión la
   * toma `social`, que es donde vive la regla.
   */
  private async buildView(
    user: User,
    viewerId?: string,
    graph?: SocialGraphInfo,
    postsCount?: number,
    notesCount?: number,
    isVerified?: boolean,
  ): Promise<UserPublicView> {
    const [info, countedPosts, countedNotes, verified] = await Promise.all([
      graph ?? this.socialService.getGraphInfoFor([user.id], viewerId).then((m) => m.get(user.id)!),
      postsCount ??
        this.postsService
          .countByAuthorIds([user.id], PostKind.MEDIA)
          .then((m) => m.get(user.id) ?? 0),
      notesCount ??
        this.postsService
          .countByAuthorIds([user.id], PostKind.NOTE, viewerId)
          .then((m) => m.get(user.id) ?? 0),
      isVerified ?? this.accounts.verifiedUserIds([user.id]).then((set) => set.has(user.id)),
    ]);
    const includeExtended = this.socialService.canViewWithGraph(user, viewerId, info);
    return this.toUserPublic(user, {
      includeExtended,
      graph: info,
      postsCount: countedPosts,
      notesCount: countedNotes,
      isVerified: verified,
    });
  }

  private toMe(user: User, publicView: UserPublicView): MeView {
    return {
      ...publicView,
      email: user.email,
      role: user.role,
      requestedAccountType: user.requestedAccountType,
      usernameChangeAvailableAt:
        usernameChangeAvailableAt(user.usernameChangedAt ?? null)?.toISOString() ?? null,
    };
  }

  private async requireById(id: string): Promise<User> {
    const user = await this.findById(id);
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return user;
  }

  private async toUserPublic(
    user: User,
    opts: {
      includeExtended: boolean;
      graph: SocialGraphInfo;
      postsCount: number;
      notesCount: number;
      isVerified: boolean;
    },
  ): Promise<UserPublicView> {
    const [avatarUrl, bannerUrl] = await Promise.all([
      user.avatarKey ? this.storageService.getSignedDownloadUrl(user.avatarKey) : null,
      user.bannerKey ? this.storageService.getSignedDownloadUrl(user.bannerKey) : null,
    ]);

    const base: UserPublicView = {
      id: user.id,
      username: user.username,
      name: user.name ?? '',
      avatarUrl,
      bannerUrl,
      isPublic: user.isPublic,
      accountType: user.accountType,
      isVerified: opts.isVerified,
      postsCount: opts.postsCount,
      notesCount: opts.notesCount,
      followersCount: opts.graph.followersCount,
      followingCount: opts.graph.followingCount,
      viewerFollows: opts.graph.viewerFollows,
      followsViewer: opts.graph.followsViewer,
    };

    if (!opts.includeExtended) {
      return base;
    }
    return {
      ...base,
      bio: user.bio ?? null,
      // Cómo curó el dueño su feed: los visitantes con acceso lo ven exactamente igual que él.
      feedSettings: {
        layout: user.feedLayout,
        columns: user.feedColumns,
        gap: user.feedGap,
      },
    };
  }
}
