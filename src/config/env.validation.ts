import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().default(3000),
  CORS_ORIGIN: Joi.string().optional(),

  DATABASE_URL: Joi.string().required(),

  JWT_ACCESS_SECRET: Joi.string().min(16).required(),
  JWT_ACCESS_EXPIRES_IN: Joi.string().default('15m'),
  JWT_REFRESH_SECRET: Joi.string().min(16).required(),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),

  // Baja definitiva: días hasta desmontar el contenido (reversible antes) y si corre el job.
  TEARDOWN_DELAY_DAYS: Joi.number().integer().min(1).default(30),
  TEARDOWN_JOB_ENABLED: Joi.boolean().default(true),

  UPLOAD_MAX_IMAGE_MB: Joi.number().positive().default(15),
  UPLOAD_MAX_VIDEO_MB: Joi.number().positive().default(250),
  UPLOAD_MAX_AUDIO_MB: Joi.number().positive().default(50),
  UPLOAD_MAX_TEXT_MB: Joi.number().positive().default(5),
  UPLOAD_MAX_AVATAR_MB: Joi.number().positive().default(5),
  UPLOAD_MAX_BANNER_MB: Joi.number().positive().default(10),

  // Correo transaccional (Brevo). Sin clave fuera de producción, el correo se escribe en el log.
  BREVO_API_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  MAIL_FROM: Joi.string()
    .email()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),
  MAIL_FROM_NAME: Joi.string().default('Micelio'),

  TRASH_RETENTION_DAYS: Joi.number().integer().min(1).max(365).default(30),
  ACCOUNT_DELETION_GRACE_DAYS: Joi.number().integer().min(1).max(365).default(30),

  AWS_REGION: Joi.string().required(),
  AWS_S3_BUCKET: Joi.string().required(),
  AWS_ACCESS_KEY_ID: Joi.string().required(),
  AWS_SECRET_ACCESS_KEY: Joi.string().required(),
  AWS_S3_ENDPOINT: Joi.string().uri().optional().allow(''),
  AWS_S3_FORCE_PATH_STYLE: Joi.string().valid('true', 'false').default('false'),
  AWS_S3_SIGNED_URL_EXPIRES_IN: Joi.number().default(300),
  AWS_S3_DOWNLOAD_URL_EXPIRES_IN: Joi.number().integer().min(600).max(604800).default(21600),
});
