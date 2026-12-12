import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PostKind } from '@prisma/client';
import { FoldersService } from '../folders/folders.service';
import { PostsService } from '../posts/posts.service';
import { TrashItemDto, TrashItemType, TrashListDto } from './dto/trash-item.dto';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** Tope de ítems por tipo en el listado de la papelera. */
const LIST_LIMIT = 200;

/**
 * Papelera del usuario (`/api/me/trash`): **solo orquesta**. Cada dominio es dueño de sus filas
 * borradas (`PostsService`, `FoldersService`); aquí se juntan en un listado, se restauran o se
 * purgan, y `purgeExpired` es lo que ejecuta el job diario (`TrashPurgeJob`).
 */
@Injectable()
export class TrashService {
  constructor(
    private readonly postsService: PostsService,
    private readonly foldersService: FoldersService,
    private readonly configService: ConfigService,
  ) {}

  private get retentionDays(): number {
    return this.configService.get<number>('retention.trashDays') ?? 30;
  }

  async list(userId: string): Promise<TrashListDto> {
    const [posts, folders] = await Promise.all([
      this.postsService.listTrashed(userId, LIST_LIMIT),
      this.foldersService.listTrashed(userId, LIST_LIMIT),
    ]);
    const purgeAt = (deletedAt: Date) =>
      new Date(deletedAt.getTime() + this.retentionDays * MS_PER_DAY);
    const items: TrashItemDto[] = [
      ...posts.map((post) => ({
        type: post.kind === PostKind.NOTE ? TrashItemType.NOTE : TrashItemType.POST,
        id: post.id,
        title: post.title,
        thumbnailUrl: post.thumbnailUrl,
        deletedAt: post.deletedAt,
        purgeAt: purgeAt(post.deletedAt),
      })),
      ...folders.map((folder) => ({
        type: TrashItemType.FOLDER,
        id: folder.id,
        title: folder.name,
        thumbnailUrl: null,
        deletedAt: folder.deletedAt,
        purgeAt: purgeAt(folder.deletedAt),
      })),
    ].sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime());
    return { items, retentionDays: this.retentionDays };
  }

  restorePost(userId: string, id: string): Promise<void> {
    return this.postsService.restore(id, userId);
  }

  restoreFolder(userId: string, id: string): Promise<void> {
    return this.foldersService.restore(id, userId);
  }

  purgePost(userId: string, id: string): Promise<void> {
    return this.postsService.purgeOwned(id, userId);
  }

  purgeFolder(userId: string, id: string): Promise<void> {
    return this.foldersService.purgeOwned(id, userId);
  }

  /** Borra para siempre todo lo que lleva en la papelera más de `retentionDays`. */
  async purgeExpired(now: Date = new Date()): Promise<{ posts: number; folders: number }> {
    const cutoff = new Date(now.getTime() - this.retentionDays * MS_PER_DAY);
    // Publicaciones primero: sus archivos de biblioteca bloquean la purga de la carpeta.
    const posts = await this.postsService.purgeExpired(cutoff);
    const folders = await this.foldersService.purgeExpired(cutoff);
    return { posts, folders };
  }
}
