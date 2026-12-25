import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { EventsService, SOROBAN_RPC_PROVIDER } from './events.service';
import { AuditController } from './audit.controller';
import { WebhookController } from './webhook.controller';
import { Webhook } from './webhook.entity';
import { WebhookDelivery } from './webhook-delivery.entity';
import { EventCursor } from './event-cursor.entity';
import { SorobanRpcProvider } from './soroban-rpc.provider';
import { LeaderboardProofModule } from '../leaderboard/leaderboard-proof.module';
import { CryptoModule } from '../crypto/crypto.module';
import { CorrelationModule } from '../common/correlation/correlation.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Webhook, WebhookDelivery, EventCursor]),
    AuditModule,
    LeaderboardProofModule,
    CryptoModule,
    CorrelationModule,
  ],
  providers: [
    EventsService,
    SorobanRpcProvider,
    { provide: SOROBAN_RPC_PROVIDER, useExisting: SorobanRpcProvider },
  ],
  controllers: [AuditController, WebhookController],
  exports: [EventsService],
})
export class EventsModule {}
