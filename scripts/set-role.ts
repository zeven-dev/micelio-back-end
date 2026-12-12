/**
 * Cambia el rol de plataforma de un usuario existente (la única forma de crear el primer ADMIN,
 * porque `PATCH /admin/users/:id/role` ya exige ser ADMIN).
 *
 *   npm run admin:create -- --email persona@correo.com            # → ADMIN
 *   npm run admin:create -- --email persona@correo.com --role SUPPORT
 *
 * Usa DATABASE_URL del entorno (.env). Sube `tokenVersion`: cierra sus sesiones abiertas.
 */
import { PrismaClient, Role } from '@prisma/client';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const email = arg('email')?.trim().toLowerCase();
  const role = (arg('role') ?? 'ADMIN').toUpperCase();
  if (!email || !Object.values(Role).includes(role as Role)) {
    console.error('Uso: npm run admin:create -- --email <correo> [--role ADMIN|SUPPORT|USER]');
    process.exit(1);
  }
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      console.error(`No existe un usuario con el correo ${email}. Regístralo primero en la app.`);
      process.exit(1);
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { role: role as Role, tokenVersion: { increment: 1 } },
    });
    console.log(`@${user.username} (${email}): ${user.role} → ${role}. Vuelve a iniciar sesión.`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
