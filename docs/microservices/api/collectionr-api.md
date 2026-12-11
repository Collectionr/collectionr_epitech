# API CollectionR — Cartes & Prix

## 1. Vue d'ensemble

Cette API expose aux clients (web / mobile) :

- les **informations des cartes** Pokémon (métadonnées) ;
- les **prix de marché** agrégés.

Elle est servie par le **backend NestJS (sur adaptateur Fastify), TypeScript**. Les données sont
lues dans **PostgreSQL**, alimenté par le **Microservice TCG** :

- **métadonnées** synchronisées depuis **TCGdex** (cf. [externe-api.md](externe-api.md)) ;
- **prix** collectés via la cascade TCGdex (niv. 1) → PokeTrace (niv. 2) → eBay Browse API (niv. 3)
  → TCGFast (niv. 4) (cf. [marketplace-scraper.md](../marketplace/marketplace-scraper.md)).

> L'API CollectionR **lit** la base ; elle ne déclenche jamais de collecte à la demande.

---

## 2. Modèles de données

### Card

Métadonnées d'une carte. L'image référence le **CDN externe** (aucune image n'est stockée
localement, conformément à l'architecture runtime).

```json
{
  "id": "swsh3-20",
  "name": "Charizard VMAX",
  "set": "Darkness Ablaze",
  "number": "20",
  "rarity": "Holo Rare VMAX",
  "types": ["Fire"],
  "hp": 330,
  "language": "EN",
  "image": "https://assets.tcgdex.net/en/swsh/swsh3/20/high.webp"
}
```

### MarketPrice (DTO agrégé)

> **`MarketPrice` est un DTO d'API agrégé**, calculé à partir des lignes de la table `card_prices`
> (et non une table). `average_price` est la **moyenne** des prix collectés pour une carte, une
> source, un **état** et une **langue** donnés. Voir le modèle `CardPrice` dans
> [marketplace-scraper.md](../marketplace/marketplace-scraper.md).

```json
{
  "card_id": "swsh3-20",
  "source": "tcgdex",
  "condition": "NM",
  "language": "EN",
  "currency": "EUR",
  "average_price": 45.50,
  "updated_at": "2026-06-14T03:00:00Z"
}
```

> **Convention :** `snake_case` pour les payloads JSON exposés par l'API ; `camelCase` pour les
> attributs Prisma côté code. La couche de présentation (NestJS/Fastify) assure la conversion.

---

## 3. Endpoints

### GET /cards/:id

Récupère une carte.

```
GET /cards/swsh3-20
```

Réponse :

```json
{
  "id": "swsh3-20",
  "name": "Charizard VMAX",
  "set": "Darkness Ablaze",
  "rarity": "Holo Rare VMAX",
  "types": ["Fire"],
  "hp": 330,
  "language": "EN",
  "image": "https://assets.tcgdex.net/en/swsh/swsh3/20/high.webp"
}
```

### GET /cards/search

Recherche et autocomplétion dans le catalogue. Chemin complet : `GET /api/v1/cards/search`
(préfixe global `/api/v1`).

- **Public** (aucune authentification) et en **lecture seule** : la recherche ne modifie ni le
  catalogue ni aucune collection.
- La réponse est un **tableau JSON** (vide s'il n'y a aucun résultat), pas un objet enveloppe.
- Les champs de cette réponse sont en **camelCase** (`nameEn`, `imageUrlFr`…), contrairement à la
  convention `snake_case` du § 2.

#### Paramètres

Tous sont optionnels, mais il en faut **au moins un** parmi `q`, `query`, `name`, `set` et `number`.
Un critère de recherche vide ou fait d'espaces est ignoré (sauf `q` ou `query` vide quand l'autre est
rempli : 400). Un `limit` ou un `language` vide est refusé (400). Les espaces de début et de fin
sont retirés ; le texte est normalisé en Unicode NFC. Un paramètre inconnu est refusé (400).

| Paramètre | Type | Règle | Cherche dans |
| --- | --- | --- | --- |
| `q` | texte | 2 à 100 caractères, **ou un seul chiffre** (`0` à `9`) | nom (EN ou FR), numéro, id TCGdex (`swsh3-20`), set (nom EN/FR, code officiel, code FR, id TCGdex) |
| `query` | texte | **alias de `q`**, même règle | idem |
| `name` | texte | 2 à 100 caractères | nom de la carte (EN ou FR) |
| `set` | texte | 2 à 100 caractères | nom EN/FR, code officiel, code FR ou id TCGdex du set |
| `number` | texte | 1 à 100 caractères | numéro imprimé |
| `language` | `en` ou `fr` | défaut `en` | voir « Langue » |
| `limit` | entier | de 1 à 50, défaut **20** | nombre maximal de résultats |

- La recherche est **insensible à la casse**, mais **pas aux accents** (« Ecarlate » ne trouve pas
  « Écarlate »). Chaque critère cherche une **sous-chaîne** (« chariz » trouve « Charizard »).
- Les critères se **combinent avec ET** : `name`, `set` et `number` restreignent toujours les
  résultats, y compris avec `q`.
- Un chiffre seul est accepté pour `q` et `query` (`q=4`), pas pour `name` ni `set`. Une lettre seule
  (`q=a`) est refusée.
- `q` et `query` peuvent être donnés ensemble s'ils ont la **même valeur** (après retrait des
  espaces) ; sinon 400, y compris si l'un des deux est vide.
- Les caractères de contrôle et les caractères invisibles (zéro-largeur, séparateurs de ligne) sont
  refusés (400). Les caractères `%`, `_` et `\` sont cherchés **comme du texte**.

#### Numéros

Un numéro reste du **texte** et est renvoyé **tel qu'il est stocké** (`6`, `006`, `TG01`).
Pour les numéros de **1 à 3 chiffres** (ASCII), `6`, `06` et `006` sont **équivalents** : ils sont
sélectionnés et classés ensemble, dans `q`, `query` et `number`. Cette règle ne s'applique ni à
`TG01` ni aux numéros de plus de 3 caractères (`0006`), comparés comme du texte (casse ignorée).

#### Classement

Le classement est fait **par la base avant l'application de `limit`** : une carte très pertinente ne
peut pas être écartée par la limite. Les critères se départagent dans cet ordre :

1. **Niveau de pertinence de `q` / `query`** (seulement s'il est fourni) :
   1. numéro égal au terme (ou équivalent) ;
   2. nom exact, anglais ou français ;
   3. nom commençant par le terme ;
   4. nom contenant le terme ;
   5. autres correspondances (set, id TCGdex, numéro contenant le terme).
2. **Filtre `number`** : un numéro égal au terme (ou équivalent) avant un numéro qui le contient
   seulement. Avec `q`, ce critère ne départage que **dans un même niveau** : il ne change jamais
   l'ordre des 5 niveaux.
3. **Nom selon la langue**, croissant (voir ci-dessous).
4. **`tcgdexId`**, unique : l'ordre est total, deux requêtes identiques donnent la même page.

Sans `q` ni `number`, l'ordre est celui des critères 3 et 4. Exemple : `q=mew` renvoie d'abord les
cartes nommées « Mew ex », puis « Mewtwo », puis « Mew V », **avant** les cartes dont seul le code de
set est `MEW`.

#### Langue

`language` choisit le nom **affiché** dans `name` et le nom sur lequel l'ordre alphabétique est fait :
`nameEn` pour `en`, `nameFr` pour `fr`. Si une carte n'a pas de nom français (`nameFr` absent, `null`),
le nom anglais le remplace, comme pour `name`. Un nom français vide (`""`) est un nom : il s'affiche
vide et se trie en premier. La **recherche** porte toujours sur les noms anglais **et** français.
L'ordre des lettres est celui de la collation de la base (`en_US.utf8` dans l'environnement de test) :
l'accent ne sert qu'à départager (« Zebra » avant « Zèbre »), ce qui peut différer d'un tri
JavaScript (`localeCompare`). Le frontend doit conserver l'ordre reçu.

#### Réponse

Chaque élément du tableau :

| Champ | Type | Description |
| --- | --- | --- |
| `id` | UUID (texte) | identifiant interne de la carte ; c'est le `cardId` attendu par `POST /api/v1/collections/:id/cards` |
| `tcgdexId` | texte | id TCGdex (`swsh3-20`) |
| `number` | texte | numéro imprimé, zéros initiaux conservés |
| `name` | texte | nom selon `language` (repli sur l'anglais) |
| `nameEn` | texte | nom anglais |
| `nameFr` | texte ou `null` | nom français, `null` si non traduit |
| `category` | texte | `Pokemon`, `Trainer` ou `Energy` (code anglais, traduit par le client), jamais `null` |
| `rarity` | texte ou `null` | rareté en anglais telle que TCGdex l'écrit (code, traduit par le client), `null` si absente |
| `set` | objet | `{ id, tcgdexId, nameEn, nameFr, abbreviationOfficial, abbreviationFr }` : `id`, `tcgdexId` et `nameEn` sont des textes ; `nameFr`, `abbreviationOfficial` et `abbreviationFr` sont du texte ou `null` |
| `imageUrlEn` | texte ou `null` | URL de base de l'image (sans extension ; ajouter `/low.webp` ou `/high.webp`) |
| `imageUrlFr` | texte ou `null` | idem, version française |

`category` et `rarity` ont le même format que la carte d'une entrée de collection (`CardViewDto`).

#### Codes HTTP et cache

| Code | Cas | `Cache-Control` |
| --- | --- | --- |
| 200 | recherche réussie, tableau éventuellement vide | `public, max-age=60` |
| 400 | aucun critère, terme ou `limit` invalide, lettre seule, caractère interdit, paramètre inconnu, `q` ≠ `query` | `no-store` |
| 429 | trop de requêtes (limite globale, 100 par 60 s par défaut : `THROTTLE_LIMIT` et `THROTTLE_TTL`) | `no-store` |
| 500 | erreur serveur, corps générique sans détail interne | `no-store` |

Les erreurs ont le format commun `{ statusCode, error, message, timestamp, path }`. Cette route ne
renvoie pas de 404 : une recherche sans résultat est un 200 avec `[]`.

#### Exemples

Recherche avec `q`, puis avec son alias `query` (même résultat) :

```
GET /api/v1/cards/search?q=pikachu&limit=1
GET /api/v1/cards/search?query=pikachu&limit=1
```

```json
[
  {
    "id": "48981a5a-6e4f-4700-a910-c56732ee8db9",
    "tcgdexId": "base1-58",
    "number": "58",
    "name": "Pikachu",
    "nameEn": "Pikachu",
    "nameFr": "Pikachu",
    "category": "Pokemon",
    "rarity": "Common",
    "set": {
      "id": "e4b07207-6ba7-49f8-a6d3-f8054e8391fb",
      "tcgdexId": "base1",
      "nameEn": "Base Set",
      "nameFr": "Set de Base",
      "abbreviationOfficial": "BS",
      "abbreviationFr": "BAS"
    },
    "imageUrlEn": "https://assets.tcgdex.net/en/base/base1/58",
    "imageUrlFr": "https://assets.tcgdex.net/fr/base/base1/58"
  }
]
```

Autres appels :

```
GET /api/v1/cards/search?q=4                       # un chiffre seul : les cartes numérotées 4, 04 ou 004 d'abord
GET /api/v1/cards/search?number=006                # d'abord les numéros 6, 06 et 006 (même rang, triés par nom), puis ceux qui contiennent « 006 »
GET /api/v1/cards/search?name=Dracaufeu&language=fr   # noms français affichés et triés en français
GET /api/v1/cards/search?name=Pikachu&set=Base&number=58   # trois filtres combinés avec ET
GET /api/v1/cards/search?q=a                       # 400 : une lettre seule est refusée
```

Exemple d'erreur (400) :

```json
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "The search term must be between 2 and 100 characters long",
  "timestamp": "2026-12-01T11:25:08.570Z",
  "path": "/api/v1/cards/search?q=a"
}
```

### GET /market/:id

Récupère les derniers prix disponibles pour une carte.

```
GET /market/swsh3-20
```

Réponse :

```json
{
  "card_id": "swsh3-20",
  "prices": [
    {
      "source": "tcgdex",
      "condition": "NM",
      "language": "EN",
      "currency": "EUR",
      "average_price": 45.50,
      "updated_at": "2026-06-14T03:00:00Z"
    }
  ]
}
```

> Si le Microservice TCG ne s'est pas encore exécuté pour cette carte, la réponse est **vide** —
> **aucune collecte n'est déclenchée à la demande**.

---

## 4. Sources des données

| Donnée | Source | Voie |
|--------|--------|------|
| Métadonnées + images | TCGdex | `Worker TCG API` → PostgreSQL |
| Prix EUR (Cardmarket) + USD (TCGPlayer/eBay), gradés PSA/BGS/CGC | TCGdex → PokeTrace → eBay Browse → TCGFast | `Worker TCG API` / `Worker TCG Scraping` → PostgreSQL |
| Estimation de prix | Modèle IA | `Worker TCG Prediction` |

---

## 5. Codes de réponse

| Code | Signification     |
| ---- | ----------------- |
| 200  | Succès            |
| 400  | Requête invalide  |
| 404  | Carte introuvable |
| 429  | Trop de requêtes  |
| 500  | Erreur serveur    |

---

## 6. Notes

- `average_price` est une **valeur agrégée** dérivée des prix collectés, pas un prix brut unique.
- La **langue** fait partie de l'identité d'un prix : deux prix ne sont comparables qu'à langue, état
  et édition identiques.
- Attribution des sources et **disclaimer de non-affiliation** à Nintendo / The Pokémon Company à
  afficher côté client (cf. garde-fous légaux dans [marketplace-scraper.md](../marketplace/marketplace-scraper.md)).

---

## Sources

- Données de cartes et exemple `swsh3-20` (Charizard VMAX) : **API TCGdex** — voir [externe-api.md](externe-api.md).
- Modèle de prix, agrégation et CGU : voir [marketplace-scraper.md](../marketplace/marketplace-scraper.md) (§6 et §11).
- Stack backend (NestJS / Fastify) : voir [clean-architecture.md](../../backend/clean-architecture.md).
