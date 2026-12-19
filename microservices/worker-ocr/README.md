# Worker OCR

Worker Python du pipeline OCR de Collectionr (COLLR-729). Il prend les jobs dans Redis OCR, lit
l'image dans le Shared Volume, exécute l'inférence, écrit le résultat dans le Shared Volume, puis
publie le statut dans Redis.

Il suit le [contrat Backend ↔ Worker OCR](../../docs/AI/workflow/contrat-backend-worker-ocr.md),
**seule référence** pour ce que s'échangent les deux services : format du job, des événements de
statut et du fichier résultat, codes d'erreur, délais. Ce README ne les recopie pas ; il décrit
comment le worker applique le contrat et comment le faire tourner.

Il est **indépendant du backend**, qui dépose les jobs : il n'expose aucune route HTTP et ne connaît
que Redis et le Shared Volume. Si le backend s'arrête, il continue de vider la file ; s'il s'arrête,
les jobs attendent dans la file.

> **État actuel** : socle aligné sur le contrat. L'inférence est simulée par un moteur factice
> (`stub`), qui ne décode pas l'image. Le modèle réel (COLLR-736) et la conteneurisation (COLLR-749)
> font l'objet de tickets dédiés. Côté backend, rien ne dépose encore de job : le script
> `scripts/enqueue_jobs.py` joue ce rôle pour les essais.

## Fonctionnement

```text
Backend                     Redis OCR                Shared Volume             Worker OCR
   │                                                                               │
   ├─ écrit jobs/{job_id}/input.<ext> ──────────────────▶                          │
   ├─ XADD ocr:jobs ───────────▶                                                   │
   │                             └──── XREADGROUP (le plus ancien) ───────────────▶│
   │                             ◀──── XADD ocr:events  « processing » ────────────┤
   │                                                     ── lit l'image ──────────▶│ inférence
   │                                                     ◀─ écrit result.json ─────┤
   │                             ◀──── XADD ocr:events  « done » ou « error » ─────┤
   │                                                     ◀─ supprime l'image ──────┤
   │                             ◀──── XACK + XDEL ────────────────────────────────┤
   ◀─ lit le statut, puis result.json, puis supprime jobs/{job_id}/
```

- **File FIFO sur un Redis Stream.** Le worker prend le job le plus ancien, un à la fois. Les workers
  partagent un *consumer group* : chaque job n'est remis qu'à un seul d'entre eux, ce qui permet
  d'en lancer plusieurs.
- **Aucun job perdu.** Un job pris reste « en attente d'acquittement » dans Redis jusqu'à la fin de
  son traitement. Au démarrage, le worker reprend ceux qu'il a laissés en plan. Un job abandonné
  depuis plus de `OCR_CLAIM_MIN_IDLE` secondes par un worker arrêté est repris par un autre.
- **Un job terminé quitte Redis.** Un Redis Stream garde une entrée même acquittée : le worker
  l'acquitte et la supprime en une seule transaction, sinon `ocr:jobs` grossirait sans fin. C'est
  valable tant qu'un seul groupe lit ce flux.
- **Redis ne porte que le statut.** Le résultat est un fichier, `jobs/{job_id}/result.json`, écrit
  sous un nom temporaire puis renommé : le backend ne lit jamais un fichier à moitié écrit.
  L'événement `done` n'est publié qu'une fois ce fichier complet.
- **L'image est gardée après un échec que le backend peut réessayer** (`MODEL_UNAVAILABLE`,
  `INFERENCE_FAILED`) : le nouvel essai relit le même fichier. Elle est supprimée sur `done` et sur
  toute autre erreur. Si le backend ne rejoue pas le job, c'est lui qui supprime le dossier
  ([contrat §6.2](../../docs/AI/workflow/contrat-backend-worker-ocr.md#62-codes-derreur)).
- **Chaque événement porte le numéro d'essai (`attempt`) du job traité.** Un essai rejoué parce que
  son acquittement s'est perdu republie son erreur avec son propre numéro : le backend peut l'ignorer
  ([contrat §6.1](../../docs/AI/workflow/contrat-backend-worker-ocr.md#61-statuts-côté-backend)).
  Seul un `INVALID_JOB` peut ne pas en avoir, quand le message ne permet pas de le lire.
- **Un job livré deux fois n'est pas recalculé.** Si un `result.json` valide existe déjà pour ce
  `job_id`, le worker republie `done` sans relancer l'inférence.
- **Un job pris après son échéance (`expires_at`) n'est pas traité** : le worker répond
  `JOB_EXPIRED` sans ouvrir l'image.
- **Un message hors contrat ne bloque jamais la file.** Si son `job_id` est utilisable, le worker
  répond `INVALID_JOB` ; sinon il le journalise et le supprime. Les journaux donnent le **nom** des
  champs fautifs, jamais leur valeur.
- **Le worker n'ouvre que l'image du job**, à l'emplacement que le contrat impose
  (`jobs/{job_id}/input.<ext>`). Tout autre chemin (`..`, chemin absolu, dossier d'un autre job) est
  un job invalide.

Codes d'erreur publiés par le worker (leur sens et les réessais sont dans le
[contrat §6.2](../../docs/AI/workflow/contrat-backend-worker-ocr.md#62-codes-derreur)) :

| Code | Quand le worker le publie | Image |
| --- | --- | --- |
| `INVALID_JOB` | le message du job ne respecte pas le contrat | pas touchée |
| `JOB_EXPIRED` | le job est pris après `expires_at` | supprimée |
| `IMAGE_NOT_FOUND` | l'image n'est pas dans le volume | — |
| `IMAGE_UNREADABLE` | le moteur ne peut pas décoder l'image | supprimée |
| `NO_CARD_DETECTED` | le moteur ne trouve aucune carte | supprimée |
| `MODEL_UNAVAILABLE` | le moteur ne peut pas tourner (modèle non chargé, mémoire insuffisante) | **gardée** |
| `INFERENCE_FAILED` | tout autre échec : erreur du moteur, sortie que le contrat refuse, volume inaccessible (droits, erreur d'E/S), `result.json` impossible à écrire | **gardée** |

Le texte qui accompagne un code est fixe : aucun chemin du volume ni message d'une bibliothèque ne
sort du worker. Le détail d'une erreur est dans ses journaux.

Les textes lus par le modèle (nom, code d'extension, numéro, rareté) sont nettoyés avant d'être
écrits : les espaces et retours à la ligne autour sont retirés, ceux du milieu ramenés à un seul
espace. Un texte vide devient `null` (champ non lu), ce n'est pas une erreur
([contrat §5.3](../../docs/AI/workflow/contrat-backend-worker-ocr.md#53-fichier-résultat-worker--backend--jobsjob_idresultjson)).

## Structure

```text
microservices/worker-ocr/
├── pyproject.toml            # dépendances + configuration Ruff / mypy / Pytest / couverture
├── requirements.txt          # versions épinglées (exécution), générées depuis pyproject.toml
├── requirements-dev.txt      # versions épinglées (exécution + outils de dev)
├── .env.example              # variables d'environnement documentées
├── app/
│   ├── main.py               # point d'entrée : configuration, câblage, signaux d'arrêt
│   ├── core/                 # configuration validée, logs JSON, client Redis
│   ├── jobs/
│   │   ├── contract.py       # constantes du contrat (version, noms de fichiers, tailles maximales)
│   │   ├── models.py         # les trois documents du contrat : job, événement, fichier résultat
│   │   ├── queue.py          # file des jobs (Redis Stream lu par un consumer group)
│   │   ├── events.py         # publication des événements de statut
│   │   ├── volume.py         # fichiers du Shared Volume : image du job, result.json
│   │   ├── consumer.py       # boucle de traitement : la vie d'un job, du début à la fin
│   │   └── replies.py        # contrôle de la forme des réponses de Redis
│   └── inference/            # interface du moteur d'inférence + moteur factice
├── scripts/
│   └── enqueue_jobs.py       # test manuel du worker, sans backend
├── tests/                    # miroir de app/ et scripts/ (Redis en mémoire, aucune infra requise)
└── Models/                   # notebooks d'évaluation des modèles OCR (COLLR-532)
```

Un nouveau modèle s'ajoute dans `app/inference/` en implémentant `InferenceEngine`
(`load()` une fois au démarrage, `predict()` par image), puis en le déclarant dans `factory.py` et
dans les valeurs de `OCR_MODEL`. `predict()` reçoit le chemin de l'image et rend un `CardReading`
(ce qui a été lu sur la carte ; un champ illisible reste vide). Pour signaler un échec, il lève
`ImageUnreadableError`, `NoCardDetectedError`, `ModelUnavailableError` ou `InferenceError` : le
worker en déduit le code d'erreur du contrat.

Les exemples JSON du contrat (`docs/AI/workflow/exemples-contrat-ocr/`) servent de jeux d'essai aux
tests, comme côté backend : le worker doit lire et écrire exactement ces documents.

## Installation

Python 3.12 ou plus. Depuis `microservices/worker-ocr/` :

```bash
python3 -m venv .venv                # Windows : py -3.13 -m venv .venv
source .venv/bin/activate            # Windows : .venv\Scripts\activate
pip install -r requirements-dev.txt  # versions épinglées
cp .env.example .env                 # puis renseigner REDIS_URL et OCR_SHARED_DIR
```

`.env` est ignoré par Git : ne jamais le committer.

Après une modification des dépendances dans `pyproject.toml`, régénérer les deux fichiers avec
[uv](https://docs.astral.sh/uv/) et committer le résultat :

```bash
uv pip compile pyproject.toml --universal --python-version 3.12 -o requirements.txt
uv pip compile pyproject.toml --extra dev --universal --python-version 3.12 -c requirements.txt -o requirements-dev.txt
```

## Configuration

Les variables sont lues dans l'environnement, puis dans `.env`. Elles sont validées au démarrage
(`app/core/config.py`) ; une valeur invalide empêche le démarrage (code de sortie `1`). Le log
`Invalid configuration` donne alors le **nom** des variables en cause, jamais leur valeur :
`REDIS_URL` peut contenir le mot de passe. Un caractère spécial du mot de passe (`#`, `@`, `/`…)
doit être encodé dans l'URL (`%23` pour `#`).

| Variable | Obligatoire | Défaut | Description |
| --- | --- | --- | --- |
| `LOG_LEVEL` | non | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` (mêmes valeurs que le backend). |
| `REDIS_URL` | **oui** | — | `redis://[:<mot_de_passe>@]<hote>:<port>/<base>` (`rediss://` pour TLS). Instance Redis OCR. |
| `REDIS_CONNECT_TIMEOUT` | non | `5` | Délai de connexion à Redis, en secondes. |
| `OCR_SHARED_DIR` | **oui** | — | Racine du Shared Volume, le dossier qui contient `jobs/`. Il doit exister : le worker ne démarre pas sans. C'est le même volume que celui du backend (`/data/ocr` dans son pod). |
| `OCR_MODEL` | non | `stub` | Moteur d'inférence chargé au démarrage. Seul `stub` (factice) existe pour l'instant. |
| `OCR_STUB_DELAY` | non | `0` | Moteur factice : durée d'inférence simulée par job, en secondes (0-60). |
| `OCR_JOBS_STREAM` | non | `ocr:jobs` | Flux Redis des jobs. Doit être le même que côté backend. |
| `OCR_EVENTS_STREAM` | non | `ocr:events` | Flux Redis des événements de statut. Doit être le même que côté backend. |
| `OCR_CONSUMER_GROUP` | non | `ocr-workers` | Groupe que se partagent tous les workers OCR. |
| `OCR_CONSUMER_NAME` | non | nom de la machine | Nom de ce worker dans le groupe : unique par worker, et identique d'un redémarrage à l'autre pour qu'il retrouve ses jobs. |
| `OCR_QUEUE_BLOCK_TIMEOUT` | non | `5` | Durée d'une lecture bloquante de la file, en secondes (1-60). C'est aussi le délai maximal avant qu'un worker inactif prenne en compte une demande d'arrêt. |
| `OCR_CLAIM_MIN_IDLE` | non | `20` | Temps, en secondes (1-3600), au bout duquel le job d'un worker qui ne répond plus est repris par un autre. À garder **au-dessus de la plus longue inférence**, sinon un job lent serait traité deux fois, et **en dessous de l'échéance d'un job** (30 s côté backend), sinon il est repris trop tard. À revoir avec le vrai modèle. |
| `OCR_EVENTS_MAX_LENGTH` | non | `10000` | Nombre d'événements conservés dans le flux des statuts (100-1000000) ; les plus anciens sont supprimés. |

Les noms des flux et du groupe sont des variables, pas des constantes : le contrat (§3) les donne
comme des exemples encore à confirmer.

`OCR_RESULT_TTL` et `OCR_JOB_MAX_ATTEMPTS` n'existent plus (le résultat n'est plus dans Redis, et
c'est le backend qui décide des réessais). S'ils traînent dans un `.env`, ils sont ignorés.

## Démarrage

```bash
python -m app.main
```

Le worker démarre même si Redis est indisponible : il le signale dans les logs et réessaie.
`Ctrl+C` ou `SIGTERM` l'arrête proprement, une fois le job en cours terminé.

## Tester le worker avec le script

Le script joue le rôle du backend : il écrit une image par job dans le Shared Volume, dépose les
jobs, suit leurs événements, lit chaque `result.json`, puis supprime les dossiers des jobs. Il faut
un Redis et un dossier qui tient lieu de Shared Volume ; en local, par exemple :

```bash
docker run -d --rm --name redis-ocr-local -p 127.0.0.1:6379:6379 redis:7.4-alpine
mkdir -p /tmp/ocr-shared             # Windows : n'importe quel dossier existant
```

avec, dans `.env`, `REDIS_URL=redis://127.0.0.1:6379/0` (sous Windows, `localhost` ajoute environ
2 secondes à chaque connexion : préférer `127.0.0.1`) et `OCR_SHARED_DIR=/tmp/ocr-shared`. Le
worker et le script lisent le même `.env` : ils utilisent donc le même dossier.

Dans un premier terminal, le worker (`OCR_STUB_DELAY=0.5` rend les étapes visibles) :

```bash
python -m app.main
```

Dans un second, le script :

```bash
python -m scripts.enqueue_jobs --count 5 --failures 2
```

Le script écrit ses logs comme le worker : une ligne JSON par événement sur stdout, au niveau
`LOG_LEVEL` (voir « Logs »). Le début de chaque ligne (`time`, `level`, `service`, `logger`) est
retiré ici :

```text
"msg": "Job queued", "job_id": "131235be-…", "number": 1, "total": 5
…
"msg": "Job status received", "job_id": "131235be-…", "number": 1, "total": 5, "status": "processing", "attempt": 1, "error_code": null
"msg": "Job status received", "job_id": "131235be-…", "number": 1, "total": 5, "status": "error", "attempt": 1, "error_code": "INFERENCE_FAILED"
…
"msg": "Job outcome", "job_id": "131235be-…", "number": 1, "status": "error", "duration_ms": null, "error_code": "INFERENCE_FAILED", "outcome_as_expected": true, "image_as_expected": true
…
"msg": "Job outcome", "job_id": "c0ffee00-…", "number": 5, "status": "done", "duration_ms": 1, "error_code": null, "outcome_as_expected": true, "image_as_expected": true
"msg": "Jobs checked", "outcomes_as_expected": true, "fifo_order": true, "images_as_expected": true
```

| Message | Niveau | Champs |
| --- | --- | --- |
| `Job queued` | info | `job_id`, `number`, `total` |
| `Job status received` | info | `job_id`, `number`, `total`, `status`, `attempt`, `error_code` |
| `Job outcome` | info, error si le job ne finit pas comme attendu | `job_id`, `number`, `status` (`null` : le worker n'a pas répondu), `duration_ms`, `error_code`, `outcome_as_expected`, `image_as_expected` |
| `Jobs checked` | info, error si une vérification échoue | `outcomes_as_expected`, `fifo_order`, `images_as_expected` |
| `Invalid event ignored` | warn | `entry_id` |
| `Redis unreachable` | error | `error_type` |

`Jobs checked` est la dernière ligne : chaque job a fini comme attendu, ils ont été traités dans
l'ordre, et la règle sur les images est respectée (supprimées par le worker, sauf celles des jobs
en échec réessayable, ici les deux `INFERENCE_FAILED`, qu'il doit garder).

| Option | Rôle |
| --- | --- |
| `--count N` | nombre de jobs à déposer (défaut 3) |
| `--failures N` | les N premiers jobs simulent un échec d'inférence (leur image commence par un marqueur que le moteur factice reconnaît) |
| `--timeout S` | échéance des jobs et temps d'attente maximal du worker, en secondes (défaut 30) |
| `--no-wait` | dépose les jobs et rend la main, sans suivre leur traitement ni nettoyer le volume |

Code de sortie : `0` si tous les jobs se terminent comme attendu, dans l'ordre, et que le worker a
supprimé ou gardé chaque image selon la règle ci-dessus ; `1` sinon ; `2` si Redis est injoignable.

Scénarios à rejouer pour vérifier l'indépendance et la robustesse :

| Scénario | Comment | Résultat attendu |
| --- | --- | --- |
| Worker arrêté | `--no-wait --timeout 300`, puis démarrer le worker | les jobs attendent, puis sont traités dans l'ordre |
| Job en échec | `--failures 1` | le job passe en `error` (`INFERENCE_FAILED`), son image est gardée, les suivants sont traités |
| Job trop vieux | `--no-wait --timeout 1`, attendre, puis démarrer le worker | `Expired job not processed`, événement `JOB_EXPIRED`, image supprimée |
| Arrêt brutal en plein job | tuer le processus, puis le relancer | `Unfinished jobs taken back`, le job interrompu est repris en premier |
| Reprise par un autre worker | tuer un worker en plein job, en lancer un second avec un autre `OCR_CONSUMER_NAME` et `OCR_CLAIM_MIN_IDLE=2` | `Jobs of a stopped worker taken over`, le job est terminé par le second |
| Coupure de Redis | arrêter puis relancer Redis | `Redis unavailable, retrying` dans les logs, puis reprise |
| Arrêt propre | `Ctrl+C` ou `docker stop` pendant un job | le job se termine, puis `Worker stopped` |

Pour regarder ce qui se passe dans Redis :

```bash
redis-cli XRANGE ocr:events - +             # les événements publiés par le worker
redis-cli XPENDING ocr:jobs ocr-workers     # les jobs pris et pas encore acquittés
redis-cli XLEN ocr:jobs                     # les jobs pas encore terminés (0 quand tout est traité)
```

## Logs

Tous les logs sortent en **JSON, une ligne par événement, sur stdout** (S05), au niveau `LOG_LEVEL`
et au même format que le backend et le microservice TCG :

```json
{"time": "2026-12-03T12:25:30.377Z", "level": "info", "service": "worker-ocr", "logger": "app.jobs.consumer", "msg": "Job finished", "job_id": "72afbf3f-1e69-4e60-9b0a-51883840ee5b", "status": "done", "duration_ms": 1, "error_code": null}
```

| Message | Niveau | Champs |
| --- | --- | --- |
| `Worker started` / `Worker stopped` | info | `engine` |
| `Job started` | info | `job_id`, `attempt` |
| `Job finished` | info | `job_id`, `status`, `duration_ms`, `error_code` |
| `Job already has a result, not run again` | warn | `job_id` |
| `Expired job not processed` | warn | `job_id` |
| `Invalid job message rejected` | error | `job_id`, `fields` |
| `Invalid job message dropped` | error | `message_size`, `fields` |
| `Unreadable job message dropped` | error | `message_size` |
| `Oversized job message dropped` | error | `message_size` |
| `Job entry without payload dropped` | error | — |
| `Unexpected error during inference` | error | `job_id`, `exc_type`, `stack_trace` |
| `Image could not be accessed` | error | `job_id`, `exc_type`, `stack_trace` |
| `Result file could not be written` | error | `job_id`, `exc_type`, `stack_trace` |
| `Image could not be deleted` | error | `job_id`, `exc_type`, `stack_trace` |
| `Unfinished jobs taken back` | warn | `jobs` |
| `Jobs of a stopped worker taken over` | warn | `jobs` |
| `Redis unavailable, retrying` | warn | `error_type` |
| `Shutdown requested` | info | `signal` |
| `Invalid configuration` | fatal | `variables` |
| `REDIS_URL cannot be parsed` | fatal | — |

`fields` liste le nom des champs qui ne respectent pas le contrat, jamais leur valeur.

Une exception n'est journalisée **que par son type** et sa pile d'appels, jamais par son message :
un message d'erreur Redis peut contenir l'hôte ou l'URL de l'instance. Aucun secret, aucune URL de
connexion et rien de ce qui a été lu sur une carte n'apparaît dans les logs.

## Qualité

Ruff pour le lint et le formatage, mypy en mode strict pour le typage, Pytest pour les tests
(Redis en mémoire avec `fakeredis`, Shared Volume dans un dossier temporaire : aucune infrastructure
requise).

```bash
ruff check .                 # lint
ruff format --check .        # vérification du formatage (ruff format . pour corriger)
mypy                         # typage statique strict (app/, scripts/ et tests/)
pytest --cov                 # tests unitaires + couverture (seuil 50 %, périmètre Python)
```

La CI (`.github/workflows/worker-ocr-ci.yaml`) lance ces mêmes commandes sur chaque PR qui touche
ce dossier ou les exemples du contrat (`docs/AI/workflow/exemples-contrat-ocr/`), que les tests
utilisent comme jeux d'essai.

Le code (identifiants, commentaires, messages de log) est en anglais ; la documentation en français.

## Limites connues

- **Un job que personne ne prend reste dans `ocr:jobs`.** Le worker supprime une entrée quand il
  l'acquitte ; tant qu'aucun worker ne tourne, les jobs déposés s'accumulent. Si un second groupe
  devait lire ce flux un jour, la suppression à l'acquittement serait à revoir.
- **Une image gardée pour un réessai attend le backend.** Après `MODEL_UNAVAILABLE` ou
  `INFERENCE_FAILED`, le worker ne la supprime pas : c'est au backend de supprimer le dossier du job
  quand il ne le rejoue pas, et à son nettoyage de secours de rattraper le reste. Le backend de
  `dev` ne fait encore ni l'un ni l'autre : ces images restent sur le volume. Le nettoyage de
  secours est apporté par la PR #136 (COLLR-420), pas encore fusionnée ; le réessai et la
  suppression immédiate à l'abandon restent à livrer (COLLR-421).
- **Un job repris est rejoué en entier**, sauf si son `result.json` est déjà écrit : le traitement
  doit rester rejouable sans effet de bord.
- **Un job repris à un worker arrêté a peu de temps devant lui.** Avec les valeurs par défaut, la
  reprise intervient après 20 secondes, pour une échéance à 30 secondes côté backend : il reste une
  dizaine de secondes pour le terminer. Passé l'échéance, le worker répond `JOB_EXPIRED` et supprime
  l'image. `OCR_CLAIM_MIN_IDLE` est à régler avec le vrai modèle, sans descendre sous la durée de sa
  plus longue inférence.
- **Le nom du worker doit survivre à un redémarrage** pour qu'il retrouve aussitôt ses jobs. Si le
  nom change (pod recréé sous un autre nom), ses jobs sont repris comme ceux d'un worker arrêté,
  après `OCR_CLAIM_MIN_IDLE`.
- **Droits sur le volume à vérifier au déploiement** (COLLR-749) : le worker doit pouvoir écrire dans
  `jobs/{job_id}/` et y supprimer l'image, le backend doit pouvoir supprimer le dossier du job
  (`result.json`, et l'image gardée après un échec réessayable).
- **Noms des flux et du groupe à confirmer** avec le backend (contrat §3).
