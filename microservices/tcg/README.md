# Microservice TCG

Socle technique FastAPI du microservice TCG de Collectionr (COLLR-493, durci par COLLR-686).
Côté API, il expose uniquement `GET /health` : aucune route métier pour l'instant. Deux workers
lisent leurs tâches dans Redis TCG (voir [Workers](#workers)), sans traitement métier ni
synchronisation de cartes pour le moment. Il est indépendant du backend NestJS (`backend/`) et se connecte à la
**même base PostgreSQL partagée** (source de vérité), via `psycopg` 3.

**Règle d'écriture en base** : le schéma (tables, colonnes, clés uniques, migrations) est le
**contrat d'interface** généré par le backend (Prisma). Le microservice TCG ne crée, ne migre et ne
modifie aucune table : il transforme les données des API externes et les écrit uniquement dans les
tables de ce contrat (UPSERT idempotents). Pour l'instant il ne fait qu'un `SELECT 1`.

## Prérequis

- Python 3.13 (même version que le pipeline OCR ; figée à `3.13.9` dans le `Dockerfile`)
- Une base PostgreSQL accessible (instance fournie par DevOps — cf. `devops/README.md`)
- Pour les workers : Redis TCG (même source ; les tests unitaires n'en ont pas besoin)

## Structure

Clean Architecture en 4 couches, alignée sur le backend (cf.
[`docs/microservices/architecture-microservices.md`](../../docs/microservices/architecture-microservices.md)).

```text
microservices/tcg/
├── pyproject.toml                # dépendances + configuration Ruff / mypy / Pytest / couverture
├── requirements.txt              # versions épinglées (exécution), générées depuis pyproject.toml
├── requirements-dev.txt          # versions épinglées (exécution + outils de dev)
├── .env.example                  # variables d'environnement documentées
├── Dockerfile                    # image multi-arch non-root, partagée par l'API et les workers
├── .lintstagedrc.json            # hook pre-commit : ruff check + ruff format
├── CLAUDE.md                     # conventions du service pour les agents IA
├── src/tcg_service/
│   ├── main.py                   # point d'entrée uvicorn (app_factory)
│   ├── config.py                 # configuration validée (Pydantic Settings)
│   ├── domain/                   # entités et ports — aucun import de framework (bloqué par Ruff)
│   │   ├── entities/             # HealthStatus, DependencyHealth
│   │   └── ports/                # HealthIndicatorPort
│   ├── application/              # cas d'usage (CheckHealthUseCase, ConsumeTasksUseCase)
│   ├── infrastructure/
│   │   ├── logging/              # logs JSON sur stdout (JsonFormatter, configure_logging)
│   │   ├── persistence/          # pool psycopg 3 (Database), PostgresHealthIndicator
│   │   └── queue/                # RedisStreamsQueue (XREADGROUP / XACK)
│   └── interface/
│       ├── api/                  # FastAPI : app (create_app), routes /health, schémas Pydantic
│       └── workers/              # points d'entrée worker_api et worker_scraping
└── tests/                        # miroir de src/ + tests/integration (PostgreSQL réel)
```

`domain/` n'importe aucun framework (FastAPI, Pydantic, psycopg, redis) : la règle `TID251` de Ruff
le vérifie. Les use cases dépendent de ports (`domain/ports/`), implémentés dans `infrastructure/` et
câblés dans `interface/api/app.py` (API) et `interface/workers/runner.py` (workers).

## Installation

Depuis le dossier `microservices/tcg/` :

```bash
python3.13 -m venv .venv             # Windows : py -3.13 -m venv .venv
source .venv/bin/activate            # Windows : .venv\Scripts\activate
pip install -r requirements-dev.txt  # versions épinglées
pip install -e . --no-deps           # le package tcg_service lui-même
cp .env.example .env                 # puis renseigner DATABASE_URL (et REDIS_URL pour les workers)
```

`.env` est ignoré par Git : ne jamais le committer.

## Dépendances

`pyproject.toml` déclare les dépendances directes avec des bornes minimales (`>=`). Les versions
réellement installées sont **épinglées** dans `requirements.txt` (exécution, pour l'image Docker) et
`requirements-dev.txt` (exécution + tests/lint, contraint par `requirements.txt` pour garder les
mêmes versions). Deux installations à des dates différentes donnent ainsi le même environnement.

Après une modification des dépendances dans `pyproject.toml`, régénérer les deux fichiers avec
[uv](https://docs.astral.sh/uv/) (`pip install uv`) et committer le résultat :

```bash
uv pip compile pyproject.toml --universal --python-version 3.13 -o requirements.txt
uv pip compile pyproject.toml --extra dev --universal --python-version 3.13 -c requirements.txt -o requirements-dev.txt
```

`--universal` produit un fichier valable sur Linux, macOS et Windows (marqueurs de plateforme, ex.
`uvloop` hors Windows). Ajouter `--upgrade` pour monter de version les paquets déjà épinglés.

## Configuration

Les variables sont lues dans l'environnement, puis dans `.env`. Elles sont validées au démarrage
(`src/tcg_service/config.py`) ; une valeur invalide empêche le démarrage.

| Variable | Obligatoire | Défaut | Description |
| --- | --- | --- | --- |
| `APP_ENV` | non | `dev` | `dev` ou `staging`. En `staging`, `/docs` et `/openapi.json` sont désactivés. |
| `LOG_LEVEL` | non | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` (mêmes valeurs que le backend ; `trace` équivaut à `debug`). |
| `DATABASE_URL` | **oui** | — | `postgresql://<utilisateur>:<mot_de_passe>@<hote>:<port>/<base>` — même base que le backend. Sans paramètre Prisma (`?schema=…`). |
| `DATABASE_POOL_MAX` | non | `5` | Taille maximale du pool (1-100). |
| `DATABASE_CONNECT_TIMEOUT` | non | `5` | Délai de connexion en secondes (1-60). |
| `DATABASE_STATEMENT_TIMEOUT` | non | `30` | Délai maximal d'une requête SQL métier (UPSERT des workers), en secondes (1-600). Appliqué à toutes les connexions du pool. |
| `HEALTH_CHECK_TIMEOUT` | non | `3` | Délai maximal du contrôle PostgreSQL de `/health`, en secondes. Limité au seul `SELECT 1` de santé (`SET LOCAL`), sans effet sur les requêtes métier. |

Les workers lisent leurs propres variables (ils n'ont pas encore besoin de PostgreSQL), et
`LOG_LEVEL` :

| Variable | Obligatoire | Défaut | Description |
| --- | --- | --- | --- |
| `REDIS_URL` | **oui** | — | `redis://:<mot_de_passe>@<hote>:<port>/<base>` — Redis TCG. Caractères spéciaux du mot de passe encodés (`#` → `%23`). |
| `REDIS_CONNECT_TIMEOUT` | non | `5` | Délai de connexion à Redis en secondes (60 au maximum). |
| `WORKER_BLOCK_TIMEOUT` | non | `5` | Durée d'une lecture bloquante, en secondes (1-25). C'est aussi le délai maximal avant qu'un worker inactif voie une demande d'arrêt, d'où un maximum sous le délai de grâce K3s (30 s). |

En staging, les variables sont injectées par l'environnement (Secret K3s), pas par un fichier.

## Démarrage

```bash
uvicorn tcg_service.main:app_factory --factory --host 127.0.0.1 --port 8000 --reload
```

Le service démarre même si PostgreSQL est indisponible ; `/health` le signale alors par un 503.
Il est destiné à un usage interne (appelé par le backend), ne pas l'exposer aux clients.

## Endpoint `/health`

```bash
curl -i http://127.0.0.1:8000/health
```

Comme sur le backend (ADR-003), `/health` est un endpoint unique, hors de tout préfixe, qui vérifie
réellement les dépendances (PostgreSQL ici) : `200` si tout est disponible, `503` sinon. Le service
exécute un `SELECT 1` sur PostgreSQL (timeout `HEALTH_CHECK_TIMEOUT`) et mesure sa latence.

La réponse suit **le même contrat que le backend** (`HealthResponseDto`) — PostgreSQL disponible,
`200` :

```json
{
  "status": "ok",
  "checkedAt": "2026-10-30T15:18:26.948Z",
  "dependencies": [{ "name": "database", "status": "up", "latencyMs": 1 }]
}
```

PostgreSQL indisponible — `503` : même format avec `"status": "degraded"` et
`{ "name": "database", "status": "down", "latencyMs": null }`. La réponse ne contient jamais
d'identifiant ni de message d'erreur ; seul le type d'exception est journalisé. Le contrôle Redis
(`cache`) sera ajouté quand Redis TCG sera câblé.

## Workers

Chaque worker est un processus du même package, avec sa propre commande :

```bash
python -m tcg_service.interface.workers.worker_api
python -m tcg_service.interface.workers.worker_scraping
```

| Worker | Stream Redis TCG | Consumer group |
| --- | --- | --- |
| API | `tcg:tasks:api` | `tcg-api-workers` |
| Scraping | `tcg:tasks:scraping` | `tcg-scraping-workers` |

Ces noms sont définis dans `domain/entities/task.py` (`WorkerRole`), à réutiliser par le code qui
publiera les tâches (`XADD`, COLLR-830).

**Boucle de consommation** : le worker crée son groupe (et le stream) au besoin, prend une tâche à la
fois (`XREADGROUP`), la traite, puis l'acquitte (`XACK`) et la retire du stream (`XDEL`). Si le
traitement échoue, la tâche reste en attente (non acquittée) et le worker continue. Si Redis est
indisponible, il réessaie toutes les 2 secondes. `SIGTERM` et Ctrl+C l'arrêtent après la tâche en
cours ; le nom du consommateur est le nom d'hôte (nom du pod en K3s).

**Limites actuelles** :

- le traitement ne fait que journaliser la tâche (noms des champs, jamais les valeurs), puis
  l'acquitte : ne rien publier d'utile dans ces streams avant les traitements métier ;
- les tâches non acquittées ne sont pas encore reprises (COLLR-834) ;
- pas de retry avec backoff ni d'identifiant de corrélation (COLLR-835).

**Essayer avec un message de test** (le format des tâches reste à définir, COLLR-830) :

```bash
redis-cli -u "$REDIS_URL" XADD tcg:tasks:api '*' type test
redis-cli -u "$REDIS_URL" XPENDING tcg:tasks:api tcg-api-workers   # 0 une fois acquitté
```

## Logs

Tous les logs (service, `psycopg`, uvicorn) sortent en **JSON, une ligne par événement, sur stdout**
(S05), au niveau `LOG_LEVEL` :

```json
{"time": "2026-10-30T15:18:27.838Z", "level": "warn", "service": "tcg", "logger": "tcg_service.infrastructure.persistence.postgres_health_indicator", "msg": "PostgreSQL health check failed: AdminShutdown"}
```

Les champs passés via `extra=` sont ajoutés tels quels. Une exception (`logger.exception`) n'est
journalisée **que par son type** (`exc_type`) et sa pile d'appels (`stack_trace`), jamais par son
message : un message libpq peut contenir l'utilisateur ou l'hôte de la base.

Les logs d'accès uvicorn ne contiennent **pas l'adresse IP du client** (donnée personnelle) :
seulement `http_method`, `http_path` et `status_code`. Le filtre dépend du format de log d'accès
d'uvicorn (0.54) ; un test avec un vrai serveur uvicorn échoue si ce format change, et en attendant
un log d'accès au format inconnu est supprimé plutôt que d'exposer une IP.

## Docker

```bash
docker build -t collectionr-tcg microservices/tcg/                                            # architecture locale
docker buildx build --platform linux/amd64,linux/arm64 -t collectionr-tcg microservices/tcg/  # multi-arch
docker run --rm -p 8000:8000 -e DATABASE_URL='postgresql://…' collectionr-tcg
```

Image en deux étapes (`python:3.13.9-slim-bookworm`), qui n'installe que `requirements.txt` puis le
package. Elle tourne avec un utilisateur **non-root** (UID/GID numériques `10001`, compatibles
`runAsNonRoot`) et avec `APP_ENV=staging` par défaut (`/docs` désactivé). Toutes les variables de
configuration sont à fournir par l'environnement.

**Une seule image sert l'API et les deux workers** : seule la commande change (il n'y a pas de Dockerfile par
worker).

| Processus | Commande | Variable obligatoire |
| --- | --- | --- |
| API (commande par défaut) | `uvicorn tcg_service.main:app_factory --factory --host 0.0.0.0 --port 8000` | `DATABASE_URL` |
| Worker API | `python -m tcg_service.interface.workers.worker_api` | `REDIS_URL` |
| Worker Scraping | `python -m tcg_service.interface.workers.worker_scraping` | `REDIS_URL` |

```bash
docker run --rm -e REDIS_URL='redis://…' collectionr-tcg python -m tcg_service.interface.workers.worker_api
docker run --rm -e REDIS_URL='redis://…' collectionr-tcg python -m tcg_service.interface.workers.worker_scraping
```

L'image ne contient aucun secret. Seul le worker Scraping aura besoin d'une clé d'API, `POKETRACE_API_KEY`,
fournie par le Secret K3s `tcg-api-secrets`. Le code ne la lit pas encore (COLLR-805). Le worker API (TCGdex)
n'a pas de clé.

## Qualité

Ruff pour le lint et le formatage, mypy en mode strict pour le typage (l'équivalent du « zéro
`any` » du backend), Pytest pour les tests.

```bash
ruff check .                 # lint
ruff format --check .        # vérification du formatage (ruff format . pour corriger)
mypy                         # typage statique strict (src/ et tests/)
pytest                       # tests unitaires (aucune base requise)
pytest --cov                 # avec couverture (seuil 50 %, cf. Document QA)
```

**Hook pre-commit** : quand un commit contient des fichiers `.py` de `microservices/tcg/`, Husky lance
`ruff check --fix` puis `ruff format` dessus (`microservices/tcg/.lintstagedrc.json`). Le hook utilise le `ruff`
du venv `microservices/tcg/.venv` : il faut donc avoir suivi l'[installation](#installation).

## Vérifier la connexion PostgreSQL

1. Renseigner `DATABASE_URL` dans `.env` (instance partagée DevOps, éventuellement via
   `kubectl port-forward` — voir `devops/README.md`).
2. Démarrer le service, puis `curl -i http://127.0.0.1:8000/health` : `200` et
   `"database": "up"` confirment une connexion réelle.
3. Test d'intégration automatisé (ignoré par défaut) :

   ```bash
   TCG_TEST_DATABASE_URL='postgresql://…' pytest tests/integration
   ```

En cas de `503`, vérifier l'hôte/port, les identifiants, que la base est démarrée et que
`DATABASE_URL` n'inclut pas de paramètre Prisma. Les logs du pool (`psycopg.pool`) détaillent
l'échec de connexion côté serveur.
