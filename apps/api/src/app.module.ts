import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AppConfigModule } from './config/app-config.module';
import { DatabaseModule } from './database/database.module';
import { IdentityModule } from './modules/identity/identity.module';
import { AdminModule } from './modules/admin/admin.module';
import { AgentsModule } from './modules/agents/agents.module';
import { TasksModule } from './modules/tasks/tasks.module';

@Module({
  imports: [AppConfigModule, DatabaseModule, IdentityModule, AdminModule, AgentsModule, TasksModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
