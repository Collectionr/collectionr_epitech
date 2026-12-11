# Schéma DB — TCG App

## Diagramme

```mermaid
erDiagram
    LICENCE_TCG ||--o{ SET : contains
    SET ||--o{ CARD : contains
    CARD ||--o{ VARIANT : has
    CARDPRICE ||--o{ PRICEHISTORY : "has history"
    ROLE ||--o{ ROLE_PERMISSION : has
    PERMISSION ||--o{ ROLE_PERMISSION : "assigned to"
    ROLE ||--o{ USER : assigned_to
    VARIANT ||--o{ CARDPRICE : "has price"
    USER ||--o{ SESSION : has
    USER ||--o{ COLLECTION : creates
    USER ||--o{ AUDITLOG : performs
    USER ||--o{ SCANHISTORY : triggers
    USER ||--o{ WISHLIST : "listed in"
    USER ||--o{ CONSENT : grants
    LICENCE_TCG ||--o{ COLLECTION : classifies
    COLLECTION ||--o{ CARDENTRY : includes
    COLLECTION ||--o{ COLLECTIONVALUEHISTORY : "tracks value"
    CARD ||--o{ CARDENTRY : "is in"
    VARIANT ||--o{ CARDENTRY : uses
    VARIANT ||--o{ WISHLIST : "listed in"
    CARD ||--o{ WISHLIST : "listed in"
    SCANHISTORY ||--o{ GRADINGRESULT : produces
    GRADINGRESULT ||--o{ CARDENTRY : "graded by"
    CARD ||--o{ GRADINGRESULT : "graded"
    CARD ||--o{ COLLECTLOG : "collect logs"

    LICENCE_TCG {
        uuid id PK
        string slug UK
        string name
        string logoUrl "nullable"
        datetime createdAt
        datetime updatedAt
    }

    ROLE {
        uuid id PK
        string name
    }

    PERMISSION {
        uuid id PK
        string name
    }

    ROLE_PERMISSION {
        uuid roleId FK
        uuid permissionId FK
    }

    USER {
        uuid id PK
        string email UK
        string passwordHash
        string username
        uuid roleId FK
        boolean isActive
        string locale
        datetime termsAcceptedAt
        string termsVersion
        datetime lastLoginAt
        datetime createdAt
        datetime deletedAt
        boolean isAnonymized
    }

    CONSENT {
        uuid id PK
        uuid userId FK
        string type
        boolean granted
        datetime grantedAt
        datetime revokedAt
        string ipAddress
    }

    SESSION {
        uuid id PK
        uuid userId FK
        uuid familyId
        string refreshTokenHash
        string ipAddress "nullable"
        boolean isRevoked
        datetime rotatedAt "nullable"
        datetime createdAt
        datetime expiresAt
        datetime absoluteExpiresAt
    }

    SET {
        uuid id PK
        uuid licenceTCGId FK
        string tcgdexId UK
        string nameEn
        string nameFr "nullable"
        string serieTcgdexId "nullable"
        string serieNameEn "nullable"
        string serieNameFr "nullable"
        date releaseDate "nullable"
        string abbreviationOfficial "nullable"
        string abbreviationFr "nullable"
        string tcgOnlineCode "nullable"
        int officialCardCount
        int totalCardCount
        int normalCardCount "nullable"
        int reverseCardCount "nullable"
        int holoCardCount "nullable"
        int firstEditionCardCount "nullable"
        string logoUrlEn "nullable"
        string logoUrlFr "nullable"
        string symbolUrl "nullable"
        datetime createdAt
        datetime updatedAt
    }

    CARD {
        uuid id PK
        uuid setId FK
        string tcgdexId UK
        string number
        string nameEn
        string nameFr "nullable"
        string category
        string rarity "nullable"
        string illustrator "nullable"
        int hp "nullable"
        string[] types
        int[] dexIds
        string evolveFromEn "nullable"
        string evolveFromFr "nullable"
        string stage "nullable"
        datetime tcgdexUpdatedAt "nullable"
        string imageUrlEn "nullable"
        string imageUrlFr "nullable"
        datetime createdAt
        datetime updatedAt
    }

    VARIANT {
        uuid id PK
        uuid cardId FK
        string tcgdexVariantId "UK avec cardId"
        string type
        string subtype "nullable"
        string size
        string[] stamps
        string foil "nullable"
        int cardmarketProductId "nullable"
        int tcgplayerProductId "nullable"
        int cardtraderProductId "nullable"
        datetime createdAt
        datetime updatedAt
    }

    CARDPRICE {
        uuid id PK
        uuid cardId FK
        uuid variantId FK
        string source
        enum market "US, EU"
        string marketplace
        enum language
        enum condition "nullable"
        string gradingCompany "nullable"
        decimal grade "nullable, decimal(3,1)"
        string currency "USD (US), EUR (EU)"
        decimal price "decimal(10,2)"
        decimal lowPrice "nullable"
        decimal highPrice "nullable"
        int saleCount "nullable"
        decimal median3d "nullable"
        decimal median7d "nullable"
        decimal median30d "nullable"
        decimal avg1d "nullable"
        decimal avg7d "nullable"
        decimal avg30d "nullable"
        string url "nullable"
        datetime scrapedAt
        datetime createdAt
        datetime updatedAt
    }

    PRICEHISTORY {
        uuid cardPriceId PK, FK
        date recordedOn PK
        decimal price "decimal(10,2)"
        decimal lowPrice "nullable"
        decimal highPrice "nullable"
        int saleCount "nullable"
        decimal median3d "nullable"
        decimal median7d "nullable"
        decimal median30d "nullable"
        decimal avg1d "nullable"
        decimal avg7d "nullable"
        decimal avg30d "nullable"
        datetime createdAt
        datetime updatedAt
    }

    COLLECTION {
        uuid id PK
        uuid userId FK
        uuid licenceTCGId FK
        string name
        datetime createdAt
        datetime updatedAt
    }

    CARDENTRY {
        uuid id PK
        uuid collectionId FK
        uuid cardId FK
        uuid variantId FK "nullable"
        uuid gradingResultId FK "nullable"
        int quantity
        enum condition
        enum language
        decimal gradingNote "nullable, decimal(3,1)"
        string notes "nullable"
        datetime addedAt
        datetime updatedAt
    }

    COLLECTIONVALUEHISTORY {
        uuid id PK
        uuid collectionId FK
        float totalValue
        string currency
        datetime timestamp
    }

    WISHLIST {
        uuid id PK
        uuid userId FK
        uuid cardId FK
        uuid variantId FK "nullable"
        string priority
        datetime addedAt
    }

    SCANHISTORY {
        uuid id PK
        uuid userId FK
        string type
        string imageHash
        int detectedCount
        json detectedCards
        string status
        datetime createdAt
    }

    GRADINGRESULT {
        uuid id PK
        uuid cardId FK
        uuid userId FK
        uuid scanHistoryId FK
        float score
        float centeringScore
        float cornersScore
        float edgesScore
        float surfaceScore
        string description
        string modelVersion
        datetime createdAt
    }

    AUDITLOG {
        uuid id PK
        uuid userId FK
        string action
        string targetType
        uuid targetId
        json metadata
        datetime timestamp
        datetime expiresAt
    }

    COLLECTLOG {
        uuid id PK
        uuid cardId FK "nullable"
        string source
        string method
        enum status
        string errorMsg "nullable"
        datetime startedAt
        datetime finishedAt "nullable"
    }

    DATARETENTIONPOLICY {
        uuid id PK
        string entityType
        int retentionDays
        string description
        datetime updatedAt
    }
```

## Catalogue des cartes : contrat d'interface (COLLR-684)

`LICENCE_TCG`, `SET`, `CARD` et `VARIANT` sont possédées et migrées par le backend (Prisma, tables `licences_tcg`, `sets`, `cards`, `variants` ; le modèle Prisma de `SET` s'appelle `CardSet` pour ne pas masquer le `Set` de JavaScript). Le microservice TCG ne crée ni ne modifie aucune de ces tables : il y écrit uniquement par UPSERT, sur les clés uniques ci-dessous. Détails et décisions : ADR-015 dans `.claude/contexts/architecture.md`.

| Table | Clé de l'UPSERT | Exemple |
|-------|-----------------|---------|
| `licences_tcg` | `slug` | `pokemon` |
| `sets` | `tcgdexId` | `base1`, `swsh3`, `sv03.5` |
| `cards` | `tcgdexId` | `swsh3-20`, `sv03.5-006` |
| `variants` | `(cardId, tcgdexVariantId)` | `(<id de base1-4>, 4ffrmhcfiaejakhepqdkx7o)` |

- **Identifiants** : `tcgdexId` est l'identifiant TCGdex tel quel, identique en français et en anglais ; il sert de clé de jointure entre les deux langues. `number` est le `localId` TCGdex, en texte (zéros initiaux : `006`). L'`id` UUID est généré par la base (`DEFAULT gen_random_uuid()`) : un INSERT en SQL brut n'a pas à le fournir.
- **`variantId` de TCGdex n'est pas unique à lui seul** : il identifie un *type* d'impression (par exemple « holo, sans ombre, 1re édition ») et se retrouve sur beaucoup de cartes (les 16 premières cartes de `base1` portent les mêmes quatre). Une impression se repère donc par la carte **et** son `variantId`.
- **Français / anglais** : les **noms** (carte, set, série), le nom de l'évolution précédente et les images ont une colonne `…En` et une colonne `…Fr` dans la même ligne. L'anglais est la référence (obligatoire) ; le français est optionnel car TCGdex ne le couvre qu'à environ 95 %. Les **vocabulaires fixes** (catégorie, rareté, types, stade) n'ont qu'**une colonne, en anglais** : c'est un code que le front traduit (voir le tableau plus bas). Les nombres, codes et identifiants (PV, numéros de Pokédex…) sont lus dans la réponse anglaise.
- **Variantes** : les codes (`type`, `subtype`, `size`, `stamps`, `foil`) sont stockés en anglais seulement ; les libellés français de TCGdex sont en partie non traduits (`thank-you`, `pikachu`) et se rendent côté interface. Les types d'impression d'une carte (normale, reverse, holo, 1re édition) se déduisent de `variants`, rien n'est dupliqué sur `cards`.
- **Images** : seules les URL de base du CDN TCGdex sont stockées, sans extension (on ajoute `/high.webp` à l'affichage). Aucune image n'est stockée localement.
- **`updatedAt`** : maintenu par Prisma pour ses propres écritures seulement. Un UPSERT en SQL brut (psycopg) doit le renseigner (`updatedAt = now()`). `cards.tcgdexUpdatedAt` est une autre date : le `updated` de TCGdex, qui permet de ne retraiter que les cartes modifiées.
- **Logo** : `licences_tcg.logoUrl` est une URL, vide dans le seed (TCGdex ne fournit pas de logo de licence) ; la source reste à choisir. Aucun fichier n'est stocké.
- **Hors contrat** : prix (voir « Prix : contrat d'interface »), prédictions, légalité en tournoi (`legal`), `regulationMark` (inutiles à un collectionneur), drapeaux `has*` (déductibles de `variants`), et le détail de jeu des cartes (attaques, talents, faiblesses, résistances, coût de retraite, description, effet). Les champs `predictedPrice`, `priceLowerBound` et `priceUpperBound` de l'ancienne `CARD` sont retirés : ils appartiennent au worker de prédiction et leur table reste à définir (COLLR-801) : `docs/architecture/A02-flux-techniques.md` (étape 8) dit encore que ce worker écrit ces valeurs « en base » ; ce document est figé, il est donc en avance sur le schéma tant que cette table n'existe pas. Les anciens champs `label` et `imageUrl` de `VARIANT` disparaissent aussi : TCGdex ne donne pas d'image par variante, et `type` / `subtype` / `stamps` / `foil` remplacent le libellé.

### Règles d'écriture pour le service TCG

Ordre : licence, puis set, puis carte, puis variantes (une variante vise `cards.id`, qu'on retrouve par `tcgdexId`). Gabarit SQL canonique (colonnes abrégées) :

```sql
-- Set : le français ne doit jamais effacer une traduction déjà écrite.
INSERT INTO sets ("licenceTCGId", "tcgdexId", "nameEn", "nameFr", "officialCardCount", "totalCardCount")
SELECT id, 'swsh3', 'Darkness Ablaze', 'Ténèbres Embrasées', 189, 201 FROM licences_tcg WHERE slug = 'pokemon'
ON CONFLICT ("tcgdexId") DO UPDATE SET
  "nameEn" = EXCLUDED."nameEn",
  "nameFr" = COALESCE(EXCLUDED."nameFr", sets."nameFr"),
  "officialCardCount" = EXCLUDED."officialCardCount",
  "totalCardCount" = EXCLUDED."totalCardCount",
  "updatedAt" = now();

-- Carte : même principe ; une liste vide s'écrit '{}', jamais NULL.
INSERT INTO cards ("setId", "tcgdexId", "number", "nameEn", "nameFr", "category", "types")
SELECT id, 'swsh3-20', '20', 'Charizard VMAX', 'Dracaufeu VMAX', 'Pokemon', ARRAY['Fire'] FROM sets WHERE "tcgdexId" = 'swsh3'
ON CONFLICT ("tcgdexId") DO UPDATE SET
  "nameEn" = EXCLUDED."nameEn",
  "nameFr" = COALESCE(EXCLUDED."nameFr", cards."nameFr"),
  "types" = EXCLUDED."types",
  "updatedAt" = now();

-- Variante : la clé est la carte ET le variantId TCGdex.
INSERT INTO variants ("cardId", "tcgdexVariantId", "type", "size")
SELECT id, 'jr7oetx1mqug9', 'holo', 'standard' FROM cards WHERE "tcgdexId" = 'swsh3-20'
ON CONFLICT ("cardId", "tcgdexVariantId") DO UPDATE SET
  "type" = EXCLUDED."type", "size" = EXCLUDED."size", "updatedAt" = now();
```

- **Ce que la base fournit** : `id` (UUID) et `createdAt` ont une valeur par défaut. **`updatedAt` est à écrire explicitement** à chaque `DO UPDATE` : rien ne le met à jour tout seul. Aucun code du backend ne le lit aujourd'hui ; la fraîcheur d'une carte côté TCGdex est `cards.tcgdexUpdatedAt`.
- **Listes (`types`, `dexIds`, `stamps`)** : `NOT NULL`, refusées par la base si NULL. Un `None` Python doit devenir une liste vide.
- **Français partiel** : `COALESCE(EXCLUDED.x, x)` sur chaque colonne `…Fr`, sinon un appel qui n'a que l'anglais efface la traduction. Une carte absente en anglais ne s'écrit pas (`nameEn` est obligatoire).
- **Paramètre nullable dans un `INSERT ... SELECT`** : il demande un cast explicite (`%s::text`, `%s::integer`), sinon PostgreSQL peut répondre « could not determine data type of parameter ». Les gabarits ci-dessus l'omettent pour rester lisibles ; le test sur base réelle ajoute `::text`. Non vérifié avec psycopg.
- **Série et évolution précédente dans une seule langue** : TCGdex peut ne les fournir qu'en français. La base l'accepte (aucun `CHECK`, pour ne jamais bloquer la synchronisation) et le backend lit alors le texte français à la place de l'anglais. Écrire ce que TCGdex donne, sans le compléter.
- **`INSERT ... SELECT` sans parent n'écrit rien et ne dit rien** : si la licence, le set ou la carte visés n'existent pas, la requête réussit avec 0 ligne affectée. Le service doit vérifier que le nombre de lignes affectées vaut 1, sinon écrire dans l'ordre licence, set, carte, variantes.
- **Aucun `DELETE`** : le service n'a pas à supprimer, et les collections pointeront vers ces lignes (`ON DELETE RESTRICT`). Une carte ou une variante retirée par TCGdex, un set renommé ou renuméroté restent donc en base ; il n'existe pas de colonne d'état (`isActive`, `lastSeenAt`). **Question ouverte pour le PO.**
- **`variantId` TCGdex** : sa stabilité dans le temps n'est pas vérifiée ; s'il était recalculé, des variantes orphelines s'accumuleraient (la clé est carte + `variantId`).
- **Concurrence** : les upserts sont idempotents ; deux workers sur des cartes différentes ne se gênent pas, sur la même carte le dernier écrit gagne.
- **Droits** : le contrat « ne crée ni ne modifie aucune table » est aujourd'hui une convention. Recommandation à porter à DevOps : un rôle SQL dédié au service TCG (`SELECT`, `INSERT`, `UPDATE`, sans `DELETE` ni DDL).
- **Vérification** : `backend/prisma/catalogue/CatalogueDatabase.spec.ts` rejoue une version simplifiée de ces gabarits contre un vrai PostgreSQL jetable (clés d'upsert, `COALESCE` du français, listes `NOT NULL`, clé des variantes, `ON DELETE RESTRICT`, lecture du repository). Il est facultatif, la commande est dans l'en-tête du fichier. Il ne remplace pas un test du service TCG avec ses propres requêtes.
### Vocabulaires stockés en anglais, traduits par le front

`category`, `rarity`, `types` et `stage` de `cards` contiennent le texte anglais de TCGdex, qui joue le rôle de code. Le front (web et mobile) le traduit avec un fichier de langue, et affiche le texte anglais tel quel pour une valeur qu'il ne connaît pas encore. Valeurs observées dans les 3 sets de référence (TCGdex en ajoute avec chaque nouveau set, et ses raretés ne sont pas toutes normalisées) :

| Champ | Valeurs stockées → libellé français de TCGdex |
|-------|-----------------------------------------------|
| `category` | `Pokemon` → Pokémon · `Trainer` → Dresseur · `Energy` → Énergie |
| `types` | `Grass` → Plante · `Fire` → Feu · `Water` → Eau · `Lightning` → Électrique · `Psychic` → Psy · `Fighting` → Combat · `Darkness` → Obscurité · `Metal` → Métal · `Colorless` → Incolore · `Dragon` → Dragon |
| `stage` | `Basic` → Base · `Stage1` → Niveau 1 · `Stage2` → Niveau 2 · `VMAX` → VMAX |
| `rarity` | `Common` → Commune · `Uncommon` → Peu Commune · `Rare` → Rare · `Holo Rare`, `Holo Rare V`, `Holo Rare VMAX`, `Ultra Rare` → inchangés · `Secret Rare` → Magnifique rare · `Double rare` → Double rare · `Illustration rare` → Illustration rare · `Special illustration rare` → Illustration spéciale rare · `Hyper rare` → Hyper rare |

## Prix : contrat d'interface (COLLR-799)

`CARDPRICE`, `PRICEHISTORY` et `COLLECTLOG` sont possédées et migrées par le backend (Prisma, tables `card_prices`, `price_history`, `collect_logs`, migrations `20261204120000_add_card_prices`, `20261204140000_keep_native_price_currency` et `20261206120000_add_mint_and_aggregated_prices`). Les workers TCG ne créent ni ne modifient aucune table : ils écrivent en SQL brut selon les règles ci-dessous, le backend lit. Détails et décisions : ADR-019 dans `.claude/contexts/architecture.md`. Ce contrat remplace les modèles de `docs/microservices/marketplace/marketplace-scraper.md` §6.

| Table | Contenu | Clé de l'UPSERT |
|-------|---------|-----------------|
| `card_prices` | Dernier prix connu | `(variantId, source, market, marketplace, language, condition, gradingCompany, grade)`, `NULLS NOT DISTINCT` |
| `price_history` | Un point par jour et par prix | `(cardPriceId, recordedOn)` |
| `collect_logs` | Trace des collectes | aucune : `INSERT`, puis `UPDATE` par `id` si la tentative est close plus tard |

### Identité d'un prix

| Colonne | Règle |
|---------|-------|
| `variantId` | Obligatoire : un prix est toujours celui d'une impression (`variants.id`). `cardId` doit être la carte de cette variante (clé étrangère composite). |
| `source` | Fournisseur interrogé, en minuscules : `poketrace`, seule source écrite en base. Les archives TCGCSV servent à entraîner le modèle de prédiction hors base : aucune ligne `tcgcsv` n'est écrite (ADR-019). |
| `market` | `US` ou `EU`, comme PokeTrace. Un prix américain et un prix européen sont deux prix différents. |
| `marketplace` | Place de marché dont le fournisseur tire la valeur, en minuscules. Noms de PokeTrace : `tcgplayer`, `ebay`, `fanatics` (marché `US`), `cardmarket`, `cardmarket_unsold` (marché `EU` ; `unsold` = annonces en cours, pas des ventes). Deux places donnent deux prix. |
| `language` | Langue de la carte physique : `fr` ou `en`, comme `card_entries`. **Indépendante du marché** : voir ci-dessous. |
| `condition` | État d'une carte non gradée (`PriceCondition` : `MINT`, `NM`, `LP`, `MP`, `HP`, `DMG`) ; `NULL` pour un prix gradé et pour un prix agrégé. |
| `gradingCompany` | Société de gradation en majuscules (`PSA`, `BGS`, `CGC`…) ; `NULL` pour un prix non gradé ou agrégé. Liste ouverte. |
| `grade` | Note de 0 à 10, une décimale (`decimal(3,1)`) ; `NULL` pour un prix non gradé ou agrégé. |

Un prix est **brut** (un état), **gradé** (une société **et** une note) ou **agrégé** (ni état, ni société, ni note : la note `AGGREGATED` de PokeTrace, qui mélange tous les états, par exemple le prix principal de Cardmarket). La base refuse un état avec une note, et une société sans note ou l'inverse. La clé est déclarée `NULLS NOT DISTINCT` (PostgreSQL 15 ou plus) : sans cela deux `NULL` seraient différents et chaque rejeu ajouterait un doublon.

### Référentiels d'état, de langue et de variante

| Valeur reçue | `condition` | `gradingCompany` | `grade` |
|--------------|-------------|------------------|---------|
| `MINT` | `MINT` | | |
| `NM`, `NEAR_MINT` | `NM` | | |
| `LP`, `LIGHTLY_PLAYED` | `LP` | | |
| `MP`, `MODERATELY_PLAYED` | `MP` | | |
| `HP`, `HEAVILY_PLAYED` | `HP` | | |
| `DMG`, `DAMAGED` | `DMG` | | |
| `PSA10`, `PSA_10` | | `PSA` | `10` |
| `PSA9`, `PSA_9` | | `PSA` | `9` |
| `BGS_9_5` | | `BGS` | `9.5` |
| `AGGREGATED` | | | |

- **État** : enum `PriceCondition`, propre aux prix. Il reprend les états des cartes en collection (`NM`, `LP`, `MP`, `HP`, `DMG`) et ajoute `MINT`, que PokeTrace distingue de `NEAR_MINT` (essai avec une clé gratuite, 04/12/2026) et que les collections ne connaissent pas. `MINT` et `NM` sont deux prix différents : ne jamais écrire l'un sous l'autre.
- **Prix agrégé** : `AGGREGATED` s'écrit avec `condition`, `gradingCompany` et `grade` à `NULL`. Ce n'est le prix d'aucun état en particulier.
- **Noms PokeTrace** : la documentation publique ne cite que `NEAR_MINT` pour les états bruts, et pas d'écriture des notes décimales (consultation du 04/12/2026). Les autres orthographes sont à vérifier avec une clé. **Une valeur inconnue est écartée et journalisée, jamais approchée.**
- **Notes « premium »** (`BGS_10_BLACK_LABEL`, `CGC_10_PRISTINE`…) : ne pas utiliser `designations=split`. La clé ne distingue pas la mention, la note regroupée (`BGS` `10`) est la seule stockée.
- **Langue** : `EN` → `en`, `FR` → `fr`, toute autre langue est écartée. **Une carte anglaise et la même carte française n'ont pas le même prix : un prix n'est jamais écrit sous une autre langue que la sienne, ni sous une langue supposée.**
- **Variante** : la table `variants` du catalogue est le référentiel. La correspondance avec les cartes PokeTrace relève de COLLR-900 et COLLR-902 ; sans correspondance sûre, aucun prix n'est écrit.
- **Marché et devise** : le montant est écrit **tel que la source le donne, sans conversion**. `US` est en `USD`, `EU` en `EUR` ; la base refuse tout autre couple, et `currency` n'a pas de valeur par défaut. Cette règle remplace la conversion en euros de `marketplace-scraper.md` §7.2.

### Où PokeTrace donne le français et l'anglais

D'après la documentation publique et l'OpenAPI v2 de PokeTrace (consultation du 04/12/2026, sans clé) :

| Donnée PokeTrace | `market` | `marketplace` | `language` | `currency` |
|------------------|----------|---------------|------------|------------|
| `prices.<état>.US.ebay` (chiffres principaux) : ventes de cartes anglaises | `US` | `ebay` | `en` | `USD` |
| `prices.<état>.US.ebay.language.FR` : ventes eBay de cartes françaises, que PokeTrace convertit lui-même en dollars | `US` | `ebay` | `fr` | `USD` |
| `prices.<état>.EU.cardmarket`, détail `country.<pays>.language.<langue>` ou `language.<langue>` | `EU` | `cardmarket` | selon le détail | `EUR` |

- Les listes de cartes ne contiennent pas le détail `language` d'eBay : il n'est que dans le détail d'une carte et dans l'historique (clés `language.FR` et `language.DE`). À compter dans le quota (COLLR-905).
- Une ligne d'historique ne dit pas son marché : c'est le paramètre `market` de la requête qui le donne.
- **À vérifier avec une clé** (COLLR-917) : la documentation ne dit pas quelles langues mélange le prix principal de Cardmarket, ne cite pas de détail `FR` pour Cardmarket, et ne donne aucune langue pour `tcgplayer`. Tant que la langue d'un de ces prix n'est pas établie, **il n'est pas écrit**.

### Montants

`price` (la moyenne de la source, `avg` chez PokeTrace) est obligatoire et strictement positif : sans lui, rien n'est écrit. `lowPrice`, `highPrice`, `saleCount`, `median3d`, `median7d`, `median30d`, `avg1d`, `avg7d`, `avg30d` restent `NULL` quand la source ne les fournit pas. Tous sont dans la devise de la ligne.

### Règles d'écriture pour le service TCG

Gabarits psycopg 3. Le prix courant et le point du jour s'écrivent **dans la même transaction**.

```sql
-- Prix courant : la ligne est l'instantané de la dernière collecte.
INSERT INTO card_prices
  ("cardId", "variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany",
   "grade", "currency", "price", "lowPrice", "highPrice", "saleCount", "median3d", "median7d",
   "median30d", "avg1d", "avg7d", "avg30d", "url")
VALUES
  (%(card_id)s, %(variant_id)s, %(source)s, %(market)s, %(marketplace)s, %(language)s, %(condition)s,
   %(grading_company)s, %(grade)s, %(currency)s, %(price)s, %(low_price)s, %(high_price)s,
   %(sale_count)s, %(median_3d)s, %(median_7d)s, %(median_30d)s, %(avg_1d)s, %(avg_7d)s, %(avg_30d)s,
   %(url)s)
ON CONFLICT ("variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany", "grade")
DO UPDATE SET
  "price" = EXCLUDED."price",
  "lowPrice" = EXCLUDED."lowPrice",
  "highPrice" = EXCLUDED."highPrice",
  "saleCount" = EXCLUDED."saleCount",
  "median3d" = EXCLUDED."median3d",
  "median7d" = EXCLUDED."median7d",
  "median30d" = EXCLUDED."median30d",
  "avg1d" = EXCLUDED."avg1d",
  "avg7d" = EXCLUDED."avg7d",
  "avg30d" = EXCLUDED."avg30d",
  "url" = EXCLUDED."url",
  "scrapedAt" = now(),
  "updatedAt" = now()
RETURNING "id";
```

```sql
-- Point du jour : le rejouer le même jour le met à jour.
INSERT INTO price_history
  ("cardPriceId", "recordedOn", "price", "lowPrice", "highPrice", "saleCount",
   "median3d", "median7d", "median30d", "avg1d", "avg7d", "avg30d")
VALUES
  (%(card_price_id)s, %(recorded_on)s, %(price)s, %(low_price)s, %(high_price)s, %(sale_count)s,
   %(median_3d)s, %(median_7d)s, %(median_30d)s, %(avg_1d)s, %(avg_7d)s, %(avg_30d)s)
ON CONFLICT ("cardPriceId", "recordedOn") DO UPDATE SET
  "price" = EXCLUDED."price",
  "lowPrice" = EXCLUDED."lowPrice",
  "highPrice" = EXCLUDED."highPrice",
  "saleCount" = EXCLUDED."saleCount",
  "median3d" = EXCLUDED."median3d",
  "median7d" = EXCLUDED."median7d",
  "median30d" = EXCLUDED."median30d",
  "avg1d" = EXCLUDED."avg1d",
  "avg7d" = EXCLUDED."avg7d",
  "avg30d" = EXCLUDED."avg30d",
  "updatedAt" = now();
```

```sql
-- Reprise d'historique (non utilisée par la collecte quotidienne, qui n'importe aucun passé : ADR-019) :
-- obtenir l'id du prix sans écraser le prix courant. Les valeurs ne servent que si le prix n'existe pas
-- encore (prendre alors le point le plus récent et sa date).
INSERT INTO card_prices
  ("cardId", "variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany",
   "grade", "currency", "price", "scrapedAt")
VALUES
  (%(card_id)s, %(variant_id)s, %(source)s, %(market)s, %(marketplace)s, %(language)s, %(condition)s,
   %(grading_company)s, %(grade)s, %(currency)s, %(price)s, %(scraped_at)s)
ON CONFLICT ("variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany", "grade")
DO UPDATE SET "variantId" = card_prices."variantId"
RETURNING "id";
```

```sql
-- Trace d'une tentative.
INSERT INTO collect_logs ("cardId", "source", "status", "errorMsg", "startedAt", "finishedAt")
VALUES (%(card_id)s, %(source)s, %(status)s, %(error_msg)s, %(started_at)s, now());
```

- **Ce que la base fournit** : `id`, `createdAt`, `scrapedAt` et `collect_logs.method` (`api`) ont une valeur par défaut. **`updatedAt` est à écrire explicitement** à chaque `DO UPDATE`.
- **`recordedOn`** : jour de la valeur, en UTC ; pour un historique importé, la date donnée par la source.
- **`collect_logs`** : `status` vaut `success`, `error`, `skipped` ou `cache_hit` ; `cardId` reste `NULL` pour une tentative qui ne porte pas sur une seule carte. `errorMsg` ne contient ni secret, ni URL avec clé, ni message brut d'une bibliothèque : le type d'erreur et le code HTTP suffisent. Aucune purge n'est définie.
- **Aucun `DELETE`** : un prix que la source ne donne plus reste en base, daté par `scrapedAt`. La base refuse de supprimer une variante qui a un prix, et un prix qui a un historique.
- **Concurrence** : les UPSERT sont idempotents ; sur le même prix, le dernier écrit gagne.
- **Vérification** : `backend/src/contracts/PriceUpsert.integration-spec.ts` (`npm run test:integration`) rejoue ces écritures en SQL brut sur un vrai PostgreSQL. Les quatre gabarits ci-dessus ont aussi été exécutés avec psycopg 3.3.6 sur PostgreSQL 16 (04/12/2026) ; le service TCG garde à écrire ses propres tests.

### Côté lecture (backend)

- La date d'un prix est `scrapedAt` ; la source affichée est `source` et `marketplace` ; un montant s'affiche avec sa `currency`.
- **Une carte française se valorise avec un prix `fr`, une carte anglaise avec un prix `en`** : jamais l'un à la place de l'autre. Un prix absent reste absent.
- Ne jamais additionner ni comparer des montants de devises différentes sans conversion explicite à la lecture. Quel marché valorise une collection, et dans quelle devise l'afficher, reste à décider (COLLR-818, COLLR-809).
- Ne pas mélanger `cardmarket_unsold` (annonces) avec les prix de ventes.
- Une carte en collection à l'état `NM` se lit avec le prix `NM`, jamais avec `MINT` ni avec un prix agrégé : les collections n'ont pas de `MINT`, et un prix agrégé n'est celui d'aucun état.
- Une entrée de collection **sans variante** n'a pas de prix désigné, et une entrée gradée a une note mais pas de société : les deux règles de valorisation restent à décider (COLLR-818, COLLR-809).

> **À valider avant la mise en production** : le droit de conserver l'historique des prix. `marketplace-scraper.md` §11 ne prévoit qu'un cache court pour les prix relayés et marque le stockage PokeTrace « à confirmer ». En cas de refus, `price_history` ne doit pas être alimentée.
