# Collectionr — Backend

API principale du projet Collectionr : NestJS (adaptateur Fastify), TypeScript, PostgreSQL/Prisma. Voir `docs/backend/` à la racine du mono-repo pour le détail des conventions et de l'architecture.

## Installation

```bash
npm install
cp .env.example .env   # puis ajuster les valeurs (JWT_SECRET, DATABASE_URL, REDIS_URL)
```

PostgreSQL et Redis ne sont pas fournis par ce repo (provisionnement géré par l'équipe DevOps) : `DATABASE_URL`/`REDIS_URL` doivent pointer vers une instance déjà disponible.

La configuration est validée au démarrage : l'application refuse de démarrer si une variable requise (`DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`) est absente ou invalide. La liste complète est documentée dans `.env.example`.

## Lancement

```bash
npm run start:dev   # mode watch
npm run start:prod  # build de production
```

## Qualité

```bash
npm run lint       # ESLint
npm run test       # tests unitaires + intégration
npm run test:cov   # tests avec couverture
npm run test:e2e   # e2e, sans infrastructure (doublures en mémoire)
npm run test:integration  # contre un VRAI PostgreSQL + Redis (voir ci-dessous)
```

### Tests d'intégration (`npm run test:integration`)

Les specs unitaires mockent Prisma, Redis et bcrypt : elles ne voient ni une requête qui matche trop de lignes, ni une course entre deux transactions, ni un script Lua. `src/contracts/*.integration-spec.ts` les exercent pour de vrai (contrat des ports Auth, scénarios d'attaque sur les sessions, limiteur Redis).

Opt-in : hors de `npm test` et du hook `pre-push`, qui doivent rester exécutables sans infra. Prérequis : le PostgreSQL et le Redis fournis par DevOps, plus **une base dédiée** (jamais celle de dev — la config refuse une URL qui la désigne) :

```bash
psql -U collectionr -c "CREATE DATABASE collectionr_test"   # une fois
npm run test:integration                                     # migre collectionr_test puis lance les specs
```

Variables optionnelles : `INTEGRATION_DATABASE_URL` (défaut `postgresql://collectionr:collectionr@localhost:5432/collectionr_test`) et `INTEGRATION_REDIS_URL` (défaut `redis://localhost:6379/15`).

## Base de données (Prisma)

Toutes les commandes se lancent depuis `backend/`, contre la base pointée par `DATABASE_URL` (`.env`).

| Commande | Rôle | Quand |
| --- | --- | --- |
| `npx prisma migrate status` | Affiche l'état des migrations, sans rien modifier | Avant toute migration, après un changement de branche |
| `npm run prisma:migrate` | `prisma migrate dev` : crée une migration à partir de `schema.prisma` et l'applique | En dev, après une modification du schéma |
| `npm run prisma:migrate:deploy` | Applique les migrations existantes, n'en crée jamais | Staging, prod, CI |
| `npm run prisma:generate` | Régénère le client Prisma (`src/generated/prisma`) | Après chaque modification du schéma (Prisma 7 ne le fait plus après `migrate dev`) |
| `npm run prisma:seed` | Insère les données de référence (rôles `USER`/`ADMIN`, catalogue de démonstration : 1 licence, 3 sets, 510 cartes, 1163 variantes) puis, hors production, des données de démo (10 comptes, chacun avec une collection de 150 à 500 cartes) ; n'ajoute que ce qui manque, sans doublon ni réécriture d'une ligne existante | Après une base neuve ou un reset (Prisma 7 ne le lance plus automatiquement) |
| `npx prisma studio --port 5555` | Interface web pour parcourir et modifier les tables (http://localhost:5555) | Dev uniquement, jamais sur staging ou prod |
| `npx prisma validate` / `npx prisma format` | Vérifie / formate `schema.prisma` | Avant de commiter un changement de schéma |
| `npx prisma migrate reset` | ⚠️ **Efface toute la base** puis rejoue les migrations | Dev uniquement |

Comptes de démo (créés par `prisma:seed` selon `SEED_DEMO_DATA=true|false` ; sans cette variable, créés sauf si `NODE_ENV=production`, et une autre valeur arrête le seed) : `admin@collectionr.test` (rôle `ADMIN`) et `user1@collectionr.test` à `user9@collectionr.test` (rôle `USER`). Mot de passe commun : `Test!1234`, ou la valeur de `SEED_DEMO_PASSWORD` si elle est définie au lancement du seed. Chaque compte a une collection « Ma collection » de 150 à 500 cartes distinctes tirées du catalogue, de façon déterministe (mêmes données à chaque base neuve). Code dans `prisma/demo/`.

### Migrations et seed depuis une image (étape `tools` du Dockerfile)

L'image d'exécution ne contient ni `prisma/` ni `ts-node`. L'étape `tools` du `Dockerfile` (construite sur l'étape `build`, utilisateur non-root) permet d'appliquer les migrations et le seed sans Node.js local. `docker build backend/` produit toujours l'image d'exécution.

Le tag `:dev` suit la convention des images locales : sans tag, Docker met `:latest`, que K3s va chercher sur Internet au lieu d'utiliser la copie locale.

Depuis un poste, le conteneur tourne hors du cluster : il faut toujours ouvrir le tunnel (`./devops/scripts/dev.sh`) pour joindre PostgreSQL. Dans le conteneur, `localhost` désigne le conteneur lui-même, d'où `host.docker.internal` (Docker Desktop).

```bash
docker build --target tools -t collectionr-backend-tools:dev backend/

# Migrations (commande par défaut : npx prisma migrate deploy)
docker run --rm -e DATABASE_URL=postgresql://USER:PASSWORD@host.docker.internal:5432/DB collectionr-backend-tools:dev

# Seed
docker run --rm -e DATABASE_URL=postgresql://USER:PASSWORD@host.docker.internal:5432/DB collectionr-backend-tools:dev npm run prisma:seed
```

Avec un Docker natif sous Linux (sans Docker Desktop), ajouter `--network host` et garder `localhost` dans l'URL :

```bash
docker run --rm --network host -e DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/DB collectionr-backend-tools:dev
```

Les variables du seed (`SEED_DEMO_DATA`, `SEED_DEMO_PASSWORD`) se passent aussi avec `-e`.

Pièges :

- En changeant de branche, l'historique des migrations peut ne plus correspondre à ta base locale. Lance `npx prisma migrate status` d'abord. Si `npm run prisma:migrate` propose un reset, lis bien le message avant de répondre « y » : le reset efface toutes les données.
- Si `npx` reste bloqué sous Git Bash, utilise `./node_modules/.bin/prisma …`.

## Architecture — organisation modulaire par domaine

Le code métier est organisé sous `src/modules/<domaine>/`, chaque module respectant les quatre couches de la Clean Architecture. Le détail des principes est documenté dans `docs/backend/clean-architecture.md`.

```
src/
├── shared/                  # code transverse (ex: PrismaModule) partagé entre modules
├── modules/
│   └── <domaine>/
│       ├── domain/          # entités et règles métier — aucune dépendance externe
│       ├── application/     # use cases + ports (interfaces) — orchestrent la logique métier
│       ├── infrastructure/  # implémentations concrètes des ports (Prisma, services externes)
│       └── interface/       # controllers NestJS, DTO, exposition HTTP
└── main.ts
```

- **`domain/`** : entités et règles métier fondamentales. Ne doit importer aucun package NestJS ni Prisma.
- **`application/`** : cas d'utilisation (use cases) et ports (interfaces) consommés par le domaine. Dépend uniquement d'interfaces, jamais d'implémentations concrètes.
- **`infrastructure/`** : implémentations concrètes des ports définis en `application/` (accès Prisma, appels aux microservices IA Python, etc.).
- **`interface/`** : controllers et DTO NestJS qui reçoivent les requêtes HTTP et appellent les use cases.

Un exemple de flux complet à travers les quatre couches (`GET /health`) se trouve dans `src/modules/health/`.

## Socle applicatif (COLLR-411)

Chaque endpoint hérite automatiquement des garanties transverses configurées dans `src/shared/bootstrap/ConfigureApp.ts` :

| Garantie | Détail |
|---|---|
| Config validée | Démarrage refusé si une variable d'environnement requise est absente/invalide |
| Versioning | Préfixe global `/api/v1` (URI versioning) — `/health` reste hors préfixe pour les probes K3s |
| Validation DTO | `ValidationPipe` global : `whitelist`, `forbidNonWhitelisted`, `transform` |
| Erreurs | Format standardisé `{ statusCode, error, message, timestamp, path }` — les 5xx sont génériques côté client, détaillées dans les logs |
| CORS | Origines explicites via `CORS_ORIGINS`, credentials, pas de wildcard |
| Rate limiting | Throttler global (`THROTTLE_TTL` / `THROTTLE_LIMIT`), 429 au format standard |
| Logs | JSON structuré (pino : `level` en texte, `time` ISO, `service`), niveau via `LOG_LEVEL`, en-têtes sensibles caviardés, `pino-pretty` en dev |
| Sécurité HTTP | Helmet (`@fastify/helmet`) : CSP, `X-Frame-Options`, `nosniff`, etc. |
| Healthcheck | `GET /health` vérifie réellement PostgreSQL (`SELECT 1`) et Redis (`PING`) — 200 ok / 503 degraded |
| Documentation | Swagger UI sur `/api/docs` (JSON sur `/api/docs-json`), Bearer JWT, tags par domaine, désactivable via `SWAGGER_ENABLED` |
