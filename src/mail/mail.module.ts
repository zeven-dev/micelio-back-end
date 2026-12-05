import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BrevoMailService } from './brevo-mail.service';
import { ConsoleMailService } from './console-mail.service';
import { MAIL_SERVICE } from './mail.service';

@Module({
  providers: [
    {
      provide: MAIL_SERVICE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<string>('mail.brevoApiKey')
          ? new BrevoMailService(config)
          : new ConsoleMailService(),
    },
  ],
  exports: [MAIL_SERVICE],
})
export class MailModule {}
