import { Module } from '@nestjs/common';
import { DbService } from './db/db.service';
import { StoreService } from './db/store.service';
import { AuthService } from './auth/auth.service';
import { TablesService } from './game/tables.service';
import { GameGateway } from './game/game.gateway';
import { ApiController } from './api.controller';

@Module({
  controllers: [ApiController],
  providers: [DbService, StoreService, AuthService, TablesService, GameGateway],
})
export class AppModule {}
