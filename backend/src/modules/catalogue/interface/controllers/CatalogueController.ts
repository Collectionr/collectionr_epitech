import { BadRequestException, Controller, Get, Header, Query, UseFilters } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  CardSearchResponseDto,
  SearchCardsQueryDto,
} from '../../application/dtos/CatalogueSearchDtos';
import { SearchCardsUseCase } from '../../application/use-cases/SearchCardsUseCase';
import { NoStoreExceptionsFilter } from '../filters/NoStoreExceptionsFilter';
import { mapCatalogueError } from '../MapCatalogueError';

// How long a cache may serve a successful search again; errors are never cached (NoStoreExceptionsFilter).
const SEARCH_CACHE_MAX_AGE_SECONDS = 60;

@ApiTags('Cartes')
@Controller('cards')
export class CatalogueController {
  constructor(private readonly searchCardsUseCase: SearchCardsUseCase) {}

  @Get('search')
  @Header('Cache-Control', `public, max-age=${SEARCH_CACHE_MAX_AGE_SECONDS}`)
  @UseFilters(NoStoreExceptionsFilter)
  @ApiOperation({
    summary: 'Search cards for autocomplete',
    description:
      'Public read-only search by partial card name, set name/code or printed card number. ' +
      'Case-insensitive. Names, set names and card numbers are searched in PostgreSQL and results are limited.\n\n' +
      'A general term (q or query, same meaning) may be a single digit to look a card number up (q=4, q=006); ' +
      'a single letter is refused. Card numbers stay text and are returned as stored, but 1 to 3 digits are equal with or without leading zeros ' +
      '(6 = 06 = 006, in q, query and number); TG01 or 0006 are compared as text.\n\n' +
      'With q/query, results are ranked by relevance BEFORE the limit is applied: ' +
      '1. printed number equal to the term; 2. English or French name equal to the term; ' +
      '3. name starting with the term; 4. name containing the term; ' +
      '5. other matches (set name or code, TCGdex id, number containing the term). ' +
      'Comparisons ignore case but not accents. name, set and number always restrict the results.\n\n' +
      'Order, each criterion only breaking the ties of the previous one: 1. the relevance level (q/query only); ' +
      '2. number filter: a number equal to it (6 = 06 = 006) before a number that only contains it; ' +
      '3. the name shown for the selected language, ascending (language=fr: nameFr, nameEn when a card has no ' +
      'French name; language=en: nameEn), in the collation of the database (en_US.utf8 where tested), where an accent ' +
      'only breaks ties (Zebra before Zèbre); 4. TCGdex id. The same order applies without q/query, and the limit is always applied after it.\n\n' +
      'Each card carries its category (Pokemon, Trainer or Energy) and its rarity (null when unknown), ' +
      'as English codes: same format as the card of a collection entry.',
  })
  @ApiOkResponse({
    description:
      'Matching cards, ranked by relevance, number match, name for the selected language and TCGdex id; an empty array means no match',
    type: [CardSearchResponseDto],
    example: [
      {
        id: 'c36fbf34-c84d-4464-a0a4-aa1839ad1add',
        tcgdexId: 'swsh3-20',
        number: '20',
        name: 'Charizard VMAX',
        nameEn: 'Charizard VMAX',
        nameFr: 'Dracaufeu VMAX',
        category: 'Pokemon',
        rarity: 'Holo Rare VMAX',
        set: {
          id: '1de9327c-6851-4e26-b347-322d465e34f7',
          tcgdexId: 'swsh3',
          nameEn: 'Darkness Ablaze',
          nameFr: 'Ténèbres Embrasées',
          abbreviationOfficial: 'DAA',
          abbreviationFr: 'TEM',
        },
        imageUrlEn: 'https://assets.tcgdex.net/en/swsh/swsh3/20',
        imageUrlFr: 'https://assets.tcgdex.net/fr/swsh/swsh3/20',
      },
    ],
  })
  @ApiBadRequestResponse({
    description:
      'Missing search criteria, invalid term/limit (a single letter, a control character, too long), or q and query with different values',
  })
  @ApiTooManyRequestsResponse({ description: 'Too many requests' })
  async search(@Query() query: SearchCardsQueryDto): Promise<CardSearchResponseDto[]> {
    try {
      if (
        query.q !== undefined &&
        query.query !== undefined &&
        query.q.trim() !== query.query.trim()
      ) {
        throw new BadRequestException(
          'q and query must have the same value when both are provided',
        );
      }
      const cards = await this.searchCardsUseCase.execute({
        query: query.q ?? query.query,
        name: query.name,
        set: query.set,
        number: query.number,
        language: query.language,
        limit: query.limit,
      });
      return cards.map((card) => CardSearchResponseDto.fromCard(card, query.language ?? 'en'));
    } catch (error) {
      mapCatalogueError(error);
      throw error;
    }
  }
}
