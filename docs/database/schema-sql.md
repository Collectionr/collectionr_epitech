# Schéma DB — TCG App

## Diagramme

```mermaid
erDiagram
    LICENCE_TCG ||--o{ SET : contains
    SET ||--o{ CARD : contains
    CARD ||--o{ VARIANT : has
    CARD ||--o{ CARDPRICE : "has price"
    DATASOURCE ||--o{ CARDPRICE : provides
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
    CARD ||--o{ SCRAPELOG : "scrape logs"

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

    DATASOURCE {
        uuid id PK
        string name
        string baseUri
        boolean isActive
    }

    CARDPRICE {
        uuid id PK
        uuid cardId FK
        uuid variantId FK "nullable"
        uuid sourceId FK
        enum condition
        float price
        string currency
        datetime recordedAt
    }

    PRICEHISTORY {
        uuid id PK
        uuid cardPriceId FK
        datetime recordedAt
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

    SCRAPELOG {
        uuid id PK
        uuid cardId FK
        string source
        string status
        string errorMsg
        datetime startedAt
        datetime finishedAt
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
- **Hors contrat** : prix, prédictions, légalité en tournoi (`legal`), `regulationMark` (inutiles à un collectionneur), drapeaux `has*` (déductibles de `variants`), et le détail de jeu des cartes (attaques, talents, faiblesses, résistances, coût de retraite, description, effet). Les champs `predictedPrice`, `priceLowerBound` et `priceUpperBound` de l'ancienne `CARD` sont retirés : ils appartiennent au worker de prédiction et n'ont pas encore de ticket backend. **Table de prix à définir** : `docs/architecture/A02-flux-techniques.md` (étape 8) dit encore que ce worker écrit ces valeurs « en base » ; ce document est figé, il est donc en avance sur le schéma tant que cette table n'existe pas. Les anciens champs `label` et `imageUrl` de `VARIANT` disparaissent aussi : TCGdex ne donne pas d'image par variante, et `type` / `subtype` / `stamps` / `foil` remplacent le libellé.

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
