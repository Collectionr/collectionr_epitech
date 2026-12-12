import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { CardSearchResult } from '../../domain/entities/CardSearchResult';
import { MIN_NUMBER_TERM_LENGTH } from '../../domain/value-objects/CardCatalogueSearch';
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  MAX_SEARCH_TERM_LENGTH,
  MIN_SEARCH_TERM_LENGTH,
} from '../../domain/value-objects/CardNameSearch';

// OpenAPI has no conditional length: once trimmed, a general term is one ASCII digit or 2+ characters.
const GENERAL_TERM_PATTERN = '^\\s*(?:[0-9]|\\S.*\\S)\\s*$';
const GENERAL_TERM_DESCRIPTION = `At least ${MIN_SEARCH_TERM_LENGTH} characters, or a single digit (0-9) to look a card number up (q=4). A single letter is refused. `;

export class SearchCardsQueryDto {
  @ApiPropertyOptional({
    example: 'charizard',
    minLength: MIN_NUMBER_TERM_LENGTH,
    maxLength: MAX_SEARCH_TERM_LENGTH,
    pattern: GENERAL_TERM_PATTERN,
    description:
      'Alias for query, matching the existing frontend API convention. ' +
      GENERAL_TERM_DESCRIPTION +
      'Must be equal to query when both are given.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_TERM_LENGTH)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  q?: string;

  @ApiPropertyOptional({
    example: 'chariz',
    minLength: MIN_NUMBER_TERM_LENGTH,
    maxLength: MAX_SEARCH_TERM_LENGTH,
    pattern: GENERAL_TERM_PATTERN,
    description:
      'General term searched across card names, set names/codes, TCGdex ids and card numbers. ' +
      GENERAL_TERM_DESCRIPTION +
      'Results are ranked by relevance before the limit is applied: 1. printed number equal to the term, ' +
      '2. name equal to the term, 3. name starting with the term, 4. name containing the term, ' +
      '5. other matches (set name or code, TCGdex id, number containing the term). Names are compared in ' +
      'English and French, ignoring case; numbers are compared as text, except that 1 to 3 digits are ' +
      'equal with or without leading zeros (6 = 06 = 006; TG01 and 0006 are not changed). Inside a level, ' +
      'cards are sorted by the name shown for the selected language, then TCGdex id.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_TERM_LENGTH)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  query?: string;

  @ApiPropertyOptional({
    example: 'Charizard',
    minLength: MIN_SEARCH_TERM_LENGTH,
    maxLength: MAX_SEARCH_TERM_LENGTH,
    description: 'Partial card name in English or French.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_TERM_LENGTH)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  name?: string;

  @ApiPropertyOptional({
    example: 'Darkness Ablaze',
    minLength: MIN_SEARCH_TERM_LENGTH,
    maxLength: MAX_SEARCH_TERM_LENGTH,
    description: 'Partial set name or set code.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_TERM_LENGTH)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  set?: string;

  @ApiPropertyOptional({
    example: '006',
    minLength: MIN_NUMBER_TERM_LENGTH,
    maxLength: MAX_SEARCH_TERM_LENGTH,
    description:
      'Partial or exact printed card number, preserved as text so leading zeros remain. ' +
      'Without q/query, a number equal to the term comes before a number that only contains it, ' +
      'before the limit is applied. 1 to 3 digits are equal with or without leading zeros ' +
      '(number=6 also finds 06 and 006); other numbers (TG01, 0006) are compared as text. ' +
      'With q/query, it only breaks ties inside a relevance level.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_TERM_LENGTH)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  number?: string;

  @ApiPropertyOptional({
    enum: ['en', 'fr'],
    default: 'en',
    description:
      'Language of the name shown (`name`) and of the alphabetical order: nameEn for en, nameFr for fr ' +
      '(nameEn when a card has no French name). Names are still searched in both languages.',
  })
  @IsOptional()
  @IsIn(['en', 'fr'])
  language?: 'en' | 'fr';

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_SEARCH_LIMIT, default: DEFAULT_SEARCH_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_SEARCH_LIMIT)
  limit?: number;
}

export class CardSearchSetDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'swsh3' })
  tcgdexId!: string;

  @ApiProperty({ example: 'Darkness Ablaze' })
  nameEn!: string;

  @ApiProperty({ type: String, example: 'Ténèbres Embrasées', nullable: true })
  nameFr!: string | null;

  @ApiProperty({ type: String, example: 'DAA', nullable: true })
  abbreviationOfficial!: string | null;
  @ApiProperty({ type: String, example: 'TEM', nullable: true })
  abbreviationFr!: string | null;
}

export class CardSearchResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'swsh3-20' })
  tcgdexId!: string;

  @ApiProperty({
    example: '20',
    description: 'Printed number; leading zeros and prefixes are preserved.',
  })
  number!: string;

  @ApiProperty({ example: 'Charizard VMAX' })
  name!: string;

  @ApiProperty({ example: 'Charizard VMAX' })
  nameEn!: string;

  @ApiProperty({ type: String, example: 'Dracaufeu VMAX', nullable: true })
  nameFr!: string | null;

  @ApiProperty({
    example: 'Pokemon',
    description: 'Code in English (Pokemon, Trainer, Energy), translated by the front-end.',
  })
  category!: string;

  @ApiProperty({
    type: String,
    example: 'Holo Rare VMAX',
    nullable: true,
    description: 'Rarity code in English as TCGdex words it, null when the card has none.',
  })
  rarity!: string | null;

  @ApiProperty({ type: CardSearchSetDto })
  set!: CardSearchSetDto;

  @ApiProperty({ type: String, nullable: true })
  imageUrlEn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrlFr!: string | null;

  static fromCard(card: CardSearchResult, language: 'en' | 'fr'): CardSearchResponseDto {
    const dto = new CardSearchResponseDto();
    dto.id = card.id;
    dto.tcgdexId = card.tcgdexId;
    dto.number = card.number;
    dto.nameEn = card.nameEn;
    dto.nameFr = card.nameFr;
    dto.category = card.category;
    dto.rarity = card.rarity;
    dto.name = language === 'fr' ? (card.nameFr ?? card.nameEn) : card.nameEn;
    dto.set = {
      id: card.set.id,
      tcgdexId: card.set.tcgdexId,
      nameEn: card.set.nameEn,
      nameFr: card.set.nameFr,
      abbreviationOfficial: card.set.abbreviationOfficial,
      abbreviationFr: card.set.abbreviationFr,
    };
    dto.imageUrlEn = card.imageUrlEn;
    dto.imageUrlFr = card.imageUrlFr;
    return dto;
  }
}
