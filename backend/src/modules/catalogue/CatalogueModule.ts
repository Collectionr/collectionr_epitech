import { Module } from '@nestjs/common';
import { PrismaModule } from '../../shared/infrastructure/database/PrismaModule';
import { AuditModule } from '../audit/AuditModule';
import { CARD_REPOSITORY } from './application/ports/ICardRepository';
import { PrismaCardRepository } from './infrastructure/repositories/PrismaCardRepository';
import { SearchCardsUseCase } from './application/use-cases/SearchCardsUseCase';
import { CatalogueController } from './interface/controllers/CatalogueController';

/**
 * Card catalogue (licences, sets, cards, printings), read only: the backend never writes to it.
 * It serves the public search and autocomplete endpoint GET /api/v1/cards/search (SearchCardsUseCase,
 * CatalogueController) and exports the card repository token for the modules that read the catalogue.
 * AuditModule is imported only so that the route's error filter can reuse the global one.
 */
@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [CatalogueController],
  providers: [SearchCardsUseCase, { provide: CARD_REPOSITORY, useClass: PrismaCardRepository }],
  exports: [CARD_REPOSITORY],
})
export class CatalogueModule {}
