import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Folder } from '@prisma/client';
import { isForeignKeyViolation } from '../common/utils/prisma-errors.util';
import { DOMAIN_EVENTS, FolderDeletedEvent } from '../events/domain-events';
import { PrismaService } from '../prisma/prisma.service';
import { CreateFolderDto } from './dto/create-folder.dto';
import { UpdateFolderDto } from './dto/update-folder.dto';

/**
 * Tope de saltos al subir por el árbol. Un árbol sano nunca lo alcanza (la ruta termina en
 * `parentId: null`); existe para que un ciclo dejado por una escritura fuera de este servicio
 * no cuelgue el proceso en un `while` infinito.
 */
const MAX_TREE_DEPTH = 64;

/** Una carpeta en la papelera tal como la necesita el módulo `trash`. */
export interface TrashedFolderRef {
  id: string;
  name: string;
  deletedAt: Date;
}

/** Un eslabón del breadcrumb: de la raíz hasta la carpeta pedida, ella incluida. */
export interface FolderPathItem {
  id: string;
  name: string;
}

@Injectable()
export class FoldersService {
  private readonly logger = new Logger(FoldersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Carpetas hijas directas de `parentId` (raíz si es `null`). La biblioteca se navega nivel a
   * nivel, no en un árbol completo: una carpeta con 300 hijas no debe traerse entera.
   */
  async findAllForUser(userId: string, parentId: string | null = null) {
    if (parentId !== null) {
      await this.findOneOrFail(parentId, userId);
    }
    return this.prisma.folder.findMany({
      where: { userId, parentId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { files: true, children: { where: { deletedAt: null } } } },
      },
    });
  }

  async findOneOrFail(id: string, userId: string): Promise<Folder> {
    const folder = await this.prisma.folder.findUnique({ where: { id } });
    // Una carpeta en la papelera no existe para el resto de la app (`404`).
    if (!folder || folder.deletedAt !== null) {
      throw new NotFoundException('Carpeta no encontrada');
    }
    if (folder.userId !== userId) {
      throw new ForbiddenException('No tienes acceso a esta carpeta');
    }
    return folder;
  }

  /** Carpeta + su breadcrumb, que es lo que las dos vistas de detalle necesitan para navegar. */
  async findOneWithPath(id: string, userId: string) {
    const folder = await this.findOneOrFail(id, userId);
    const [count, path] = await Promise.all([
      this.prisma.folder.findUnique({
        where: { id },
        select: {
          _count: { select: { files: true, children: { where: { deletedAt: null } } } },
        },
      }),
      this.buildPath(folder),
    ]);
    return { ...folder, _count: count!._count, path };
  }

  async create(userId: string, dto: CreateFolderDto) {
    const parentId = dto.parentId ?? null;
    if (parentId !== null) {
      await this.findOneOrFail(parentId, userId);
    }
    await this.assertNameFree(userId, parentId, dto.name);
    return this.prisma.folder.create({ data: { name: dto.name, userId, parentId } });
  }

  /**
   * Renombra y/o mueve. `parentId` ausente = no se mueve; `parentId: null` = va a la raíz.
   * (`class-transformer` solo asigna las claves presentes en el body, así que `undefined` y
   * `null` sí se distinguen aquí.)
   */
  async update(id: string, userId: string, dto: UpdateFolderDto) {
    const folder = await this.findOneOrFail(id, userId);

    const moving = dto.parentId !== undefined;
    const parentId = moving ? (dto.parentId ?? null) : folder.parentId;
    const name = dto.name ?? folder.name;

    if (moving && parentId !== folder.parentId) {
      await this.assertMoveIsLegal(folder, parentId, userId);
    }
    if (parentId !== folder.parentId || name !== folder.name) {
      await this.assertNameFree(userId, parentId, name, id);
    }

    return this.prisma.folder.update({ where: { id }, data: { name, parentId } });
  }

  /**
   * Manda la carpeta y todo su subárbol (sub-carpetas y archivos) a la **papelera**: soft delete
   * con el mismo `deletedAt` en todas, recuperable `TRASH_RETENTION_DAYS` días. Las carpetas del
   * subárbol que ya estaban en la papelera conservan su fecha (siguen su propio plazo). Si algún
   * archivo del subárbol lo usa una publicación o nota —viva **o en la papelera**— responde `409`:
   * la fila de `post_media` los referencia con `Restrict` y la purga fallaría más adelante.
   */
  async remove(id: string, userId: string) {
    await this.findOneOrFail(id, userId);
    const folderIds = await this.collectSubtreeIds(id);

    const used = await this.prisma.fileAsset.count({
      where: {
        folderId: { in: folderIds },
        OR: [{ posts: { some: {} } }, { postCovers: { some: {} } }, { blockImages: { some: {} } }],
      },
    });
    if (used > 0) {
      throw new ConflictException(
        'Esta carpeta contiene archivos usados en publicaciones o notas (incluida la papelera); ' +
          'borra primero esas publicaciones',
      );
    }

    await this.prisma.folder.updateMany({
      where: { id: { in: folderIds }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }

  // ---- Papelera (la orquesta el módulo `trash`) ----

  /** Carpetas raíz de borrado del usuario (las de un subárbol borrado de golpe salen una vez). */
  async listTrashed(userId: string, limit: number): Promise<TrashedFolderRef[]> {
    const rows = await this.prisma.folder.findMany({
      where: { userId, deletedAt: { not: null } },
      orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
      take: limit * 4,
      select: {
        id: true,
        name: true,
        deletedAt: true,
        parent: { select: { deletedAt: true } },
      },
    });
    // Una carpeta cuyo padre cayó en el mismo borrado no se lista aparte: viaja con él.
    return rows
      .filter((row) => row.parent?.deletedAt?.getTime() !== row.deletedAt!.getTime())
      .slice(0, limit)
      .map((row) => ({ id: row.id, name: row.name, deletedAt: row.deletedAt! }));
  }

  /**
   * Saca una carpeta de la papelera con lo que cayó con ella. Si su carpeta madre sigue viva
   * vuelve ahí; si no, a la raíz. Si el nombre ya está ocupado, se le agrega ` (restaurada)`.
   */
  async restore(id: string, userId: string): Promise<void> {
    const folder = await this.requireTrashed(id, userId);
    const stamp = folder.deletedAt!;
    const subtree = await this.collectSubtreeIds(id);
    const sameBatch = await this.prisma.folder.findMany({
      where: { id: { in: subtree }, deletedAt: stamp },
      select: { id: true },
    });

    let parentId = folder.parentId;
    if (parentId !== null) {
      const parent = await this.prisma.folder.findUnique({
        where: { id: parentId },
        select: { deletedAt: true },
      });
      if (!parent || parent.deletedAt !== null) parentId = null;
    }
    let name = folder.name;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const taken = await this.prisma.folder.findFirst({
        where: { userId, parentId, name, deletedAt: null },
        select: { id: true },
      });
      if (!taken) break;
      name = `${name} (restaurada)`;
    }
    await this.prisma.$transaction([
      this.prisma.folder.update({ where: { id }, data: { name, parentId } }),
      this.prisma.folder.updateMany({
        where: { id: { in: sameBatch.map((row) => row.id) } },
        data: { deletedAt: null },
      }),
    ]);
  }

  /** Borrado definitivo desde la papelera (solo su dueño, solo si ya está en ella). */
  async purgeOwned(id: string, userId: string): Promise<void> {
    await this.requireTrashed(id, userId);
    await this.purgeFolder(id, userId);
  }

  /**
   * Purga las carpetas que llevan en la papelera desde antes de `cutoff` (job diario). Tolera
   * fallos por ítem. Devuelve cuántas carpetas raíz de borrado purgó.
   */
  async purgeExpired(cutoff: Date, batch = 200): Promise<number> {
    const expired = await this.prisma.folder.findMany({
      where: { deletedAt: { lt: cutoff } },
      orderBy: { deletedAt: 'asc' },
      take: batch,
      select: { id: true, userId: true },
    });
    let purged = 0;
    for (const folder of expired) {
      try {
        // Puede haberse ido ya con una ancestra purgada antes en este mismo lote.
        const still = await this.prisma.folder.findUnique({
          where: { id: folder.id },
          select: { id: true },
        });
        if (!still) continue;
        await this.purgeFolder(folder.id, folder.userId);
        purged += 1;
      } catch (error) {
        this.logger.error(`No se pudo purgar la carpeta ${folder.id}: ${String(error)}`);
      }
    }
    return purged;
  }

  private async requireTrashed(id: string, userId: string): Promise<Folder> {
    const folder = await this.prisma.folder.findUnique({ where: { id } });
    if (!folder || folder.deletedAt === null) {
      throw new NotFoundException('Esa carpeta no está en la papelera');
    }
    if (folder.userId !== userId) {
      throw new ForbiddenException('No tienes acceso a esta carpeta');
    }
    return folder;
  }

  /**
   * Hard delete: los ids del subárbol se recogen **antes** (la cascada no deja rastro) y el
   * evento `folder.deleted` pide a `files` limpiar los binarios de S3 por prefijo. La FK
   * `Restrict` de `post_media` puede frenarlo (un archivo usado) → `409`.
   */
  private async purgeFolder(id: string, userId: string): Promise<void> {
    const folderIds = await this.collectSubtreeIds(id);
    try {
      await this.prisma.folder.delete({ where: { id } });
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new ConflictException(
          'Esta carpeta contiene archivos usados en publicaciones; borra primero esas publicaciones',
        );
      }
      throw error;
    }
    this.eventEmitter.emit(DOMAIN_EVENTS.FOLDER_DELETED, {
      userId,
      folderIds,
    } satisfies FolderDeletedEvent);
  }

  /**
   * La carpeta y todas sus descendientes, por niveles. Topeado con `MAX_TREE_DEPTH` como el
   * resto de recorridos: un ciclo dejado por una escritura externa no puede colgar el proceso.
   */
  private async collectSubtreeIds(rootId: string): Promise<string[]> {
    const all = [rootId];
    let level = [rootId];

    for (let depth = 0; depth < MAX_TREE_DEPTH && level.length > 0; depth += 1) {
      const children = await this.prisma.folder.findMany({
        where: { parentId: { in: level } },
        select: { id: true },
      });
      level = children.map((child) => child.id).filter((childId) => !all.includes(childId));
      all.push(...level);
    }
    return all;
  }

  private async buildPath(folder: Folder): Promise<FolderPathItem[]> {
    const path: FolderPathItem[] = [{ id: folder.id, name: folder.name }];
    let currentParentId = folder.parentId;
    for (let depth = 0; depth < MAX_TREE_DEPTH && currentParentId !== null; depth += 1) {
      const parent = await this.prisma.folder.findUnique({
        where: { id: currentParentId },
        select: { id: true, name: true, parentId: true },
      });
      if (!parent) break;
      path.unshift({ id: parent.id, name: parent.name });
      currentParentId = parent.parentId;
    }
    return path;
  }

  /**
   * Una carpeta no puede colgar de sí misma ni de una de sus descendientes: eso dejaría un
   * ciclo que ninguna consulta podría recorrer y perdería el subárbol de la vista.
   */
  private async assertMoveIsLegal(
    folder: Folder,
    newParentId: string | null,
    userId: string,
  ): Promise<void> {
    if (newParentId === null) return;
    if (newParentId === folder.id) {
      throw new BadRequestException('Una carpeta no puede ser su propia carpeta madre');
    }

    const newParent = await this.findOneOrFail(newParentId, userId);

    let ancestorId = newParent.parentId;
    for (let depth = 0; depth < MAX_TREE_DEPTH && ancestorId !== null; depth += 1) {
      if (ancestorId === folder.id) {
        throw new BadRequestException(
          'No puedes mover una carpeta dentro de una de sus sub-carpetas',
        );
      }
      const ancestor: { parentId: string | null } | null = await this.prisma.folder.findUnique({
        where: { id: ancestorId },
        select: { parentId: true },
      });
      if (!ancestor) break;
      ancestorId = ancestor.parentId;
    }
  }

  /**
   * Unicidad de nombre entre hermanos, validada antes de escribir para responder 409 y no un
   * error crudo de Prisma. Los índices de la base son la red de seguridad, no la validación.
   */
  private async assertNameFree(
    userId: string,
    parentId: string | null,
    name: string,
    excludeId?: string,
  ): Promise<void> {
    const sibling = await this.prisma.folder.findFirst({
      where: {
        userId,
        parentId,
        name,
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
    if (sibling) {
      throw new ConflictException(
        parentId === null
          ? 'Ya tienes una carpeta con ese nombre'
          : 'Ya tienes una sub-carpeta con ese nombre en esta carpeta',
      );
    }
  }
}
