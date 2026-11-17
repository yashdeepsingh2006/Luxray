import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AppConfigModule } from './config/app-config.module';
import { DatabaseModule } from './database/database.module';
import { IdentityModule } from './modules/identity/identity.module';
import { AgentsModule } from './modules/agents/agents.module';

@Module({
  imports: [AppConfigModule, DatabaseModule, IdentityModule, AgentsModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
