import { BadRequestException, forwardRef, Inject, Injectable } from '@nestjs/common';
import { AccountStatus, PostVisibility, Prisma } from '@prisma/client';
import { SocialService } from '../social/social.service';
import { UsersService } from '../users/users.service';
import { MAX_AUDIENCE_SIZE } from './dto/create-note.dto';
import { PrismaService } from '../prisma/prisma.service';

/** Lo mínimo de un post que hace falta para decidir si un viewer lo puede ver. */
export interface PostAccessRef {
  id: string;
  authorId: string;
  visibility: PostVisibility;
  deletedAt: Date | null;
}

/**
 * **La** regla de visibilidad de una publicación/nota, la única que hay que llamar. Se suma a la
 * regla de cuenta (`UsersService.canViewContentOf`: perfil público o follow mutuo), que cada
 * flujo sigue aplicando por autor:
 *
 * - En la papelera (`deletedAt`) → no la ve nadie por las rutas normales (el autor la ve solo en
 *   `GET /api/me/trash`).
 * - El autor siempre ve lo suyo.
 * - `PUBLIC` → cualquiera con acceso al perfil; `FOLLOWERS` → solo follow mutuo con el autor;
 *   `GROUP` → solo las personas de `PostAudience`.
 *
 * Dos formas de consultarla: `canViewPost` (un post, p. ej. el detalle) y `visibleWhere` (un
 * fragmento de Prisma para listas, que **debe** ir en toda consulta de `post` que no sea del
 * autor sobre su propio contenido o de la papelera).
 */
@Injectable()
export class PostAccessService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => UsersService)) private readonly usersService: UsersService,
    private readonly socialService: SocialService,
  ) {}

  /** ¿Puede `viewerId` ver este post? (Sin la regla de cuenta: eso lo hace quien llama.) */
  async canViewPost(post: PostAccessRef, viewerId?: string): Promise<boolean> {
    if (post.deletedAt !== null) return false;
    if (viewerId !== undefined && viewerId === post.authorId) return true;
    switch (post.visibility) {
      case PostVisibility.PUBLIC:
        return true;
      case PostVisibility.FOLLOWERS:
        return (
          viewerId !== undefined && (await this.socialService.areMutual(post.authorId, viewerId))
        );
      case PostVisibility.GROUP: {
        if (viewerId === undefined) return false;
        const row = await this.prisma.postAudience.findUnique({
          where: { postId_userId: { postId: post.id, userId: viewerId } },
          select: { postId: true },
        });
        return row !== null;
      }
    }
  }

  /**
   * Fragmento `where` de `Post` con todo lo que `viewerId` puede ver (sin papelera). Una consulta
   * al grafo para los mutuos del viewer; el resto lo resuelve la base.
   */
  async visibleWhere(viewerId?: string): Promise<Prisma.PostWhereInput> {
    const clauses: Prisma.PostWhereInput[] = [{ visibility: PostVisibility.PUBLIC }];
    if (viewerId !== undefined) {
      const mutualIds = await this.socialService.getMutualIds(viewerId);
      clauses.push(
        { authorId: viewerId },
        { visibility: PostVisibility.FOLLOWERS, authorId: { in: mutualIds } },
        { visibility: PostVisibility.GROUP, audience: { some: { userId: viewerId } } },
      );
    }
    // Sin lo borrado ni lo de cuentas cerradas por su dueño (ocultas de inmediato).
    return { deletedAt: null, author: { status: { not: AccountStatus.CLOSED } }, OR: clauses };
  }

  /**
   * Valida y normaliza la audiencia de una nota `GROUP`: sin repetidos, sin el propio autor,
   * personas que existen, están en pie y son follows **mutuos** del autor. Devuelve los ids
   * únicos. `400` con mensaje claro si algo no cumple.
   */
  async assertAudience(authorId: string, userIds: string[]): Promise<string[]> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) {
      throw new BadRequestException('Elige al menos una persona para el grupo');
    }
    if (unique.length > MAX_AUDIENCE_SIZE) {
      throw new BadRequestException(`El grupo admite hasta ${MAX_AUDIENCE_SIZE} personas`);
    }
    if (unique.includes(authorId)) {
      throw new BadRequestException('No hace falta incluirte en el grupo: tú siempre ves tu nota');
    }
    const [active, mutualIds] = await Promise.all([
      this.usersService.filterActiveUserIds(unique),
      this.socialService.getMutualIds(authorId),
    ]);
    const mutual = new Set(mutualIds);
    if (unique.some((id) => !active.has(id) || !mutual.has(id))) {
      throw new BadRequestException(
        'El grupo solo puede incluir personas que te siguen y a las que sigues',
      );
    }
    return unique;
  }
}
