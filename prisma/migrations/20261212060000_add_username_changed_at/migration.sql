-- Cambio de username con espera de 15 días (flujo del usuario, etapa 1).
ALTER TABLE "users" ADD COLUMN "usernameChangedAt" TIMESTAMP(3);
