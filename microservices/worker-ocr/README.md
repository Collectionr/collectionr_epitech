# Worker OCR

Worker Python du pipeline OCR de Collectionr (COLLR-729, COLLR-736). Il prend les jobs dans Redis OCR, lit
l'image dans le Shared Volume, exécute l'inférence, écrit le résultat dans le Shared Volume, puis
publie le statut dans Redis.

Il suit le [contrat Backend ↔ Worker OCR](../../docs/AI/workflow/contrat-backend-worker-ocr.md),
**seule référence** pour ce que s'échangent les deux services : format du job, des événements de
statut et du fichier résultat, codes d'erreur, délais. Ce README ne les recopie pas ; il décrit
comment le worker applique le contrat et comment le faire tourner.

Il est **indépendant du backend**, qui dépose les jobs : il n'expose aucune route HTTP et ne connaît
que Redis et le Shared Volume. Si le backend s'arrête, il continue de vider la file ; s'il s'arrête,
les jobs attendent dans la file.

> **État actuel** : le worker applique le contrat et fait tourner le modèle retenu, Qwen2.5-VL
> (COLLR-736). Un moteur factice (`stub`), qui ne décode pas l'image, le remplace pour les essais
> sans carte graphique : c'est lui qui est chargé par défaut. La conteneurisation (COLLR-749) fait
> l'objet d'un ticket dédié. Côté backend, rien ne dépose encore de job : le script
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

| Code | Quand le worker le publie |
| --- | --- |
| `INVALID_JOB` | le message du job ne respecte pas le contrat |
| `JOB_EXPIRED` | le job est pris après `expires_at` |
| `IMAGE_NOT_FOUND` | l'image n'est pas dans le volume |
| `IMAGE_UNREADABLE` | le moteur ne peut pas décoder l'image |
| `NO_CARD_DETECTED` | le moteur ne trouve aucune carte |
| `MODEL_UNAVAILABLE` | le moteur ne peut pas tourner (modèle non chargé, mémoire insuffisante) |
| `INFERENCE_FAILED` | tout autre échec : erreur du moteur, sortie que le contrat refuse, volume inaccessible (droits, erreur d'E/S), `result.json` impossible à écrire |

Le texte qui accompagne un code est fixe : aucun chemin du volume ni message d'une bibliothèque ne
sort du worker. Le détail d'une erreur est dans ses journaux.

Les textes lus par le modèle (nom, code d'extension, numéro, rareté) sont nettoyés avant d'être
écrits : les espaces et retours à la ligne autour sont retirés, ceux du milieu ramenés à un seul
espace. Un texte vide devient `null` (champ non lu), ce n'est pas une erreur
([contrat §5.3](../../docs/AI/workflow/contrat-backend-worker-ocr.md#53-fichier-résultat-worker--backend--jobsjob_idresultjson)).

## Inférence

`OCR_MODEL` choisit le moteur, chargé **une seule fois au démarrage**, avant de prendre le moindre
job :

| `OCR_MODEL` | Moteur | Besoins |
| --- | --- | --- |
| `stub` (défaut) | factice : ne lit pas l'image, répond toujours la carte de l'exemple du contrat | aucun |
| `qwen` | [Qwen2.5-VL](Models/Qwen_OCR/readme.md), le modèle retenu | une carte graphique NVIDIA (8 Go) et les bibliothèques de `requirements-qwen.txt` |

**Si le moteur ne se charge pas, le worker ne démarre pas** (code de sortie `2`, log
`Model could not be loaded` avec la raison) : il ne prend aucun job qu'il ne saurait pas traiter.

Avec `qwen`, la carte est regardée en plusieurs fois. Chaque regard est une question posée au
modèle, avec sa consigne (`app/inference/prompt.py`) et une réponse en JSON. Le modèle est celui de
l'évaluation : `Qwen/Qwen2.5-VL-7B-Instruct`, poids en 4 bits (`nf4`).

1. **Décodage** de l'image (JPEG, PNG ou WebP), une seule fois, remise à l'endroit si le téléphone
   a enregistré son orientation à part. Un fichier qui n'est pas une image donne `IMAGE_UNREADABLE`.
2. **L'image entière**, ramenée à environ un million de pixels : le nom de la carte, sa langue, et
   l'endroit où elle se trouve dans l'image (sa boîte).
3. **Le bas de la carte, agrandi** : le numéro et le code d'extension. Sur l'image entière, le
   numéro fait une dizaine de pixels de haut et le modèle le lisait mal une fois sur quatre. Le
   worker découpe les 22 % du bas de la boîte, les agrandit et pose la question sur ce morceau
   seul. Sans boîte, c'est le bas de l'image qui est lu.
4. **Carte couchée** (boîte plus large que haute) : le modèle ne sait pas dire de quel côté est le
   haut de la carte. Le bas est lu remis droit dans un sens, puis dans l'autre si le numéro n'a pas
   été lu avec une probabilité d'au moins 0,9 ; le sens où le numéro est le plus sûr est gardé. Si
   le nom avait été lu avec une probabilité inférieure à 0,9, le haut de la carte est relu lui
   aussi, remis droit, et le plus probable des deux noms est gardé.
5. **Réponse inexploitable** à la première question (pas de JSON, texte coupé) : elle est posée une
   seconde fois, en tirant la réponse au sort au lieu de prendre la plus probable. Si la seconde ne
   vaut pas mieux, le job échoue avec `INFERENCE_FAILED`. Sur le bas ou le haut de la carte, une
   réponse inexploitable laisse seulement ses champs à `null`.
6. **Post-traitement** (`app/inference/postprocessing.py`) : chaque champ est contrôlé, et ce qui
   ne peut pas être imprimé sur une carte devient `null`. Le contrat le demande : ne pas deviner.

| Champ du résultat | Ce que le worker en fait |
| --- | --- |
| `name` | Texte nettoyé ; la marque que le modèle colle au nom en est détachée (`NoctaliVMAX` devient `Noctali VMAX`). `null` si le modèle ne l'a pas lu. |
| `set_number` | Gardé tel qu'imprimé (`036/167`, `TG03/TG30`), sans ce que le modèle a recopié autour (`066/064 AR` donne `066/064`). `null` s'il n'a pas la forme d'un numéro de carte : quatre chiffres d'affilée (numéro du Pokédex), points de vie, nombre seul sans barre ni lettres, ou deux numéros possibles dans le même texte. |
| `set_code` | Gardé seulement si le modèle en était sûr (probabilité d'au moins 0,5), s'il a la forme d'un code (`TWM FR`) et s'il n'est pas un morceau du numéro. Sinon `null`. |
| `language` | `fr` ou `en`, sinon `null`. `null` aussi quand le nom est écrit en japonais, en chinois ou en coréen : le modèle répond `fr` pour ces cartes. |
| `rarity` | Toujours `null` : voir « Limites connues ». |
| `confidence` | Probabilité que le modèle a donnée à ce qu'il a écrit pour le **nom et le numéro**, les deux champs qui identifient une carte (contrat §6.4). `1` s'il n'a vu aucune autre lecture possible, moins dès qu'il a hésité sur une lettre ou un chiffre, `0` s'il n'a lu ni l'un ni l'autre. |
| `model_version` | Nom du modèle, format de ses poids, puis révision des consignes et du post-traitement : `qwen2.5-vl-7b-instruct-nf4-2`. La révision (`READING_REVISION`) est à incrémenter dès qu'une consigne ou un contrôle change. |

Si le modèle répond qu'il ne voit aucune carte, le job échoue avec `NO_CARD_DETECTED`. S'il voit
une carte mais ne lit rien, le résultat est écrit avec `null` partout et une confiance à `0` : le
backend le traite comme « non identifié ». Une mémoire graphique saturée donne
`MODEL_UNAVAILABLE` pour ce job seulement ; le suivant est traité normalement.

Le temps d'inférence est dans le résultat (`processing_ms`) et dans le log `Job finished`
(`duration_ms`).

## Structure

```text
microservices/worker-ocr/
├── pyproject.toml            # dépendances + configuration Ruff / mypy / Pytest / couverture
├── requirements.txt          # versions épinglées (exécution), générées depuis pyproject.toml
├── requirements-dev.txt      # versions épinglées (exécution + outils de dev)
├── requirements-qwen.txt     # bibliothèques du modèle réel (OCR_MODEL=qwen), absentes de la CI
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
│   └── inference/
│       ├── engine.py         # interface d'un moteur, ce qu'il rend, les erreurs qu'il signale
│       ├── factory.py        # choix du moteur selon OCR_MODEL
│       ├── stub_engine.py    # moteur factice
│       ├── qwen_engine.py    # moteur réel : déroulé d'une lecture (image entière, puis morceaux agrandis), model_version
│       ├── qwen_model.py     # chargement de Qwen2.5-VL, découpe de l'image et inférence (torch, transformers, Pillow)
│       ├── prompt.py         # consignes données au modèle
│       └── postprocessing.py # contrôle de chaque champ lu, score de confiance
├── scripts/
│   └── enqueue_jobs.py       # test manuel du worker, sans backend
├── tests/                    # miroir de app/ et scripts/ (Redis en mémoire, aucune infra requise)
│   └── reference/            # le vrai modèle sur les cartes de référence (carte graphique requise)
└── Models/                   # notebooks d'évaluation des modèles OCR (COLLR-532)
```

Un nouveau modèle s'ajoute dans `app/inference/` en implémentant `InferenceEngine`
(`load()` une fois au démarrage, `predict()` par image), puis en le déclarant dans `factory.py` et
dans les valeurs de `OCR_MODEL`. `predict()` reçoit le chemin de l'image et rend un `CardReading`
(ce qui a été lu sur la carte ; un champ illisible reste vide). Pour signaler un échec, il lève
`ImageUnreadableError`, `NoCardDetectedError`, `ModelUnavailableError` ou `InferenceError` : le
worker en déduit le code d'erreur du contrat. Si `load()` échoue, il lève `ModelLoadError` avec une
raison fixe, qui est journalisée.

`qwen_model.py` est le seul fichier qui touche à torch, transformers et Pillow, et il ne les
importe qu'au chargement du modèle : avec `OCR_MODEL=stub`, le worker, ses tests et la CI tournent
sans elles.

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

Pour faire tourner le **modèle réel** (`OCR_MODEL=qwen`), il faut en plus une carte graphique NVIDIA
d'au moins 8 Go et ses bibliothèques. torch s'installe d'abord, depuis l'index qui correspond à la
version de CUDA de la machine (`nvidia-smi` la donne) :

```bash
pip install torch==2.6.0 torchvision==0.21.0 --index-url https://download.pytorch.org/whl/cu124
pip install -r requirements-qwen.txt
```

Au premier démarrage, transformers télécharge le modèle (environ 16 Go) dans son cache
(`~/.cache/huggingface`, déplaçable avec `HF_HOME`). Avec `HF_HUB_OFFLINE=1`, rien n'est
téléchargé : le worker s'arrête si le modèle n'est pas déjà là. `OCR_QWEN_MODEL` peut aussi désigner
un dossier qui contient le modèle.

`requirements-qwen.txt` est écrit à la main : ce sont les versions avec lesquelles le worker a été
essayé, pas un verrouillage complet comme `requirements.txt`. L'image Docker (COLLR-749) devra figer
le reste.

Après une modification des dépendances dans `pyproject.toml`, régénérer les deux fichiers avec
[uv](https://docs.astral.sh/uv/) et committer le résultat :

```bash
uv pip compile pyproject.toml --universal --python-version 3.12 -o requirements.txt
uv pip compile pyproject.toml --extra dev --universal --python-version 3.12 -c requirements.txt -o requirements-dev.txt
```

## Configuration

Les variables sont lues dans l'environnement, puis dans `.env`. Elles sont validées au démarrage
(`app/core/config.py`) ; une valeur invalide empêche le démarrage (code de sortie `1`), un moteur
qui ne se charge pas aussi (code de sortie `2`). Le log
`Invalid configuration` donne alors le **nom** des variables en cause, jamais leur valeur :
`REDIS_URL` peut contenir le mot de passe. Un caractère spécial du mot de passe (`#`, `@`, `/`…)
doit être encodé dans l'URL (`%23` pour `#`).

| Variable | Obligatoire | Défaut | Description |
| --- | --- | --- | --- |
| `LOG_LEVEL` | non | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` (mêmes valeurs que le backend). |
| `REDIS_URL` | **oui** | — | `redis://[:<mot_de_passe>@]<hote>:<port>/<base>` (`rediss://` pour TLS). Instance Redis OCR. |
| `REDIS_CONNECT_TIMEOUT` | non | `5` | Délai de connexion à Redis, en secondes. |
| `OCR_SHARED_DIR` | **oui** | — | Racine du Shared Volume, le dossier qui contient `jobs/`. Il doit exister : le worker ne démarre pas sans. C'est le même volume que celui du backend (`/data/ocr` dans son pod). |
| `OCR_MODEL` | non | `stub` | Moteur d'inférence chargé au démarrage : `stub` (factice) ou `qwen` (modèle réel). **À mettre à `qwen` en production** : avec `stub`, chaque scan reçoit la même carte d'exemple. |
| `OCR_QWEN_MODEL` | non | `Qwen/Qwen2.5-VL-7B-Instruct` | Modèle réel : identifiant Hugging Face du modèle, ou chemin du dossier qui le contient. Le défaut est le modèle évalué. |
| `OCR_STUB_DELAY` | non | `0` | Moteur factice : durée d'inférence simulée par job, en secondes (0-60). |
| `OCR_JOBS_STREAM` | non | `ocr:jobs` | Flux Redis des jobs. Doit être le même que côté backend. |
| `OCR_EVENTS_STREAM` | non | `ocr:events` | Flux Redis des événements de statut. Doit être le même que côté backend. |
| `OCR_CONSUMER_GROUP` | non | `ocr-workers` | Groupe que se partagent tous les workers OCR. |
| `OCR_CONSUMER_NAME` | non | nom de la machine | Nom de ce worker dans le groupe : unique par worker, et identique d'un redémarrage à l'autre pour qu'il retrouve ses jobs. |
| `OCR_QUEUE_BLOCK_TIMEOUT` | non | `5` | Durée d'une lecture bloquante de la file, en secondes (1-60). C'est aussi le délai maximal avant qu'un worker inactif prenne en compte une demande d'arrêt. |
| `OCR_CLAIM_MIN_IDLE` | non | `20` | Temps, en secondes (1-3600), au bout duquel le job d'un worker qui ne répond plus est repris par un autre. À garder **au-dessus de la plus longue inférence**, sinon un job lent serait traité deux fois, et **en dessous de l'échéance d'un job** (30 s côté backend), sinon il est repris trop tard. Le vrai modèle prend 8 à 12 s par carte, jusqu'à 15 s (« Limites connues »). |
| `OCR_EVENTS_MAX_LENGTH` | non | `10000` | Nombre d'événements conservés dans le flux des statuts (100-1000000) ; les plus anciens sont supprimés. |

Les noms des flux et du groupe sont des variables, pas des constantes : le contrat (§3) les donne
comme des exemples encore à confirmer.

`OCR_RESULT_TTL` et `OCR_JOB_MAX_ATTEMPTS` n'existent plus (le résultat n'est plus dans Redis, et
c'est le backend qui décide des réessais). S'ils traînent dans un `.env`, ils sont ignorés.

## Démarrage

```bash
python -m app.main
```

Avec le modèle réel, le worker ne prend aucun job tant que le modèle n'est pas chargé : de vingt
secondes à une minute quand le système a encore ses fichiers en mémoire, plusieurs minutes juste
après un redémarrage de la machine (16 Go à relire sur le disque). Le log `Model loaded` donne la
durée du chargement et le `model_version` qui sera écrit dans les résultats. La première inférence
est plus lente que les suivantes (une à deux secondes de plus).

Le worker démarre même si Redis est indisponible : il le signale dans les logs et réessaie.
`Ctrl+C` ou `SIGTERM` l'arrête proprement, une fois le job en cours terminé.

## Tester le worker avec le script

Le script sert à essayer la file et le cycle de vie d'un job **avec le moteur factice** : ses images
ne sont pas de vraies images, le modèle réel répondrait `IMAGE_UNREADABLE`. Pour le modèle réel,
voir « Mesures sur les cartes de référence ».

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

```text
queued      job 1/5  131235be-39c4-4aec-b36f-d101795bbd3c
…
processing  job 1/5  131235be-39c4-4aec-b36f-d101795bbd3c
error       job 1/5  131235be-39c4-4aec-b36f-d101795bbd3c
…
  #  status      duration  error
  1  error              -  INFERENCE_FAILED
  2  error              -  INFERENCE_FAILED
  3  done            1 ms  -
  4  done            1 ms  -
  5  done            1 ms  -

expected outcome for every job: yes
processed in FIFO order:        yes
images deleted by the worker:   yes
```

| Option | Rôle |
| --- | --- |
| `--count N` | nombre de jobs à déposer (défaut 3) |
| `--failures N` | les N premiers jobs simulent un échec d'inférence (leur image commence par un marqueur que le moteur factice reconnaît) |
| `--timeout S` | échéance des jobs et temps d'attente maximal du worker, en secondes (défaut 30) |
| `--no-wait` | dépose les jobs et rend la main, sans suivre leur traitement ni nettoyer le volume |

Code de sortie : `0` si tous les jobs se terminent comme attendu, dans l'ordre, et que le worker a
supprimé leurs images ; `1` sinon ; `2` si Redis est injoignable.

Scénarios à rejouer pour vérifier l'indépendance et la robustesse :

| Scénario | Comment | Résultat attendu |
| --- | --- | --- |
| Worker arrêté | `--no-wait --timeout 300`, puis démarrer le worker | les jobs attendent, puis sont traités dans l'ordre |
| Job en échec | `--failures 1` | le job passe en `error`, les suivants sont traités |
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
| `Model loaded` | info | `engine`, `model_version`, `duration_ms` |
| `Model could not be loaded` | fatal | `engine`, `reason`, `cause` (type de l'erreur d'origine) ; `exc_type` et `stack_trace` pour une erreur imprévue |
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
| `Model answer unusable, asked again` | warn | — |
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

Avec le modèle réel, torch et transformers écrivent aussi sur **stderr**, hors de ce format : une
barre de progression pendant le chargement du modèle, et un avertissement à la première inférence
(`generation flags are not valid`, sans conséquence). `HF_HUB_DISABLE_PROGRESS_BARS=1` retire la
barre de progression.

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

Les tests de `tests/reference/` font tourner le vrai modèle : ils sont ignorés tant que
`WORKER_OCR_REFERENCE_CARDS` n'est pas défini, donc par la CI, qui n'a ni carte graphique ni les
bibliothèques du modèle. Le reste du moteur réel est testé sans elles : le post-traitement et le
déroulé d'une lecture sur des réponses écrites à la main, le chargement et les erreurs sur des
doublures de torch et de transformers. Seul le calcul sur les tenseurs (`QwenModel._read`) n'est
couvert que par les tests sur le vrai modèle ; il est exclu de la mesure de couverture.

La CI (`.github/workflows/worker-ocr-ci.yaml`) lance ces mêmes commandes sur chaque PR qui touche
ce dossier ou les exemples du contrat (`docs/AI/workflow/exemples-contrat-ocr/`), que les tests
utilisent comme jeux d'essai.

Le code (identifiants, commentaires, messages de log) est en anglais ; la documentation en français.

## Mesures sur les cartes de référence

Les tests de `tests/reference/` font passer les 15 cartes annotées de l'évaluation du modèle
([`Models/Qwen_OCR/`](Models/Qwen_OCR/readme.md), COLLR-534) par le chemin d'un vrai scan : image
dans le Shared Volume, job dans la file, worker, `result.json`. Ils comparent ce qui est lu au
corrigé (`ground_truth.json`) et l'affichent à côté des chiffres de l'évaluation. Il faut une carte
graphique, les bibliothèques de `requirements-qwen.txt` et les photos, qui ne sont pas versionnées
(leur emplacement est dans le rapport d'évaluation) :

```bash
WORKER_OCR_REFERENCE_CARDS=<dossier des photos> pytest -m model -s
```

`-s` affiche le détail, au format des logs du worker : une ligne JSON par carte
(`Reference card read`, en `warn` quand la carte n'est pas identifiée), puis une ligne pour les
scores (`Reference cards scored`). Les tests échouent si le worker lit moins bien qu'ici (une
carte de marge), s'il rend un code d'extension faux, ou si une image sans carte et un fichier abîmé
ne donnent pas `NO_CARD_DETECTED` et `IMAGE_UNREADABLE`.

Mesuré le 4 décembre 2026 sur une RTX 4060 Laptop (8 Go), `model_version`
`qwen2.5-vl-7b-instruct-nf4-2`. La colonne « révision 1 » est le worker quand il lisait la carte en
une seule question (`…-nf4-1`), mesuré le même jour sur la même machine :

| | Worker | Worker, révision 1 | Évaluation (COLLR-534) |
| --- | --- | --- | --- |
| Nom exact | 15/15 | 14/15 | 14/15 |
| Numéro exact | 15/15 | 11/15 | 11/15 |
| Carte identifiée (nom et numéro exacts) | 15/15 | 10/15 | 10/15 |
| Code d'extension exact | 5/12 | 0/12 | 12/12 |
| Champ rempli alors qu'il est illisible sur la carte | 0/3 | 0/3 | 3/3 |
| Réponse exploitable du premier coup | 15/15 | 15/15 | 15/15 |
| Temps d'inférence médian | 8 729 ms | 5 430 ms | 4 397 ms |
| Mémoire graphique au pic | 6,8 Go | 7,2 Go | 7,08 Go |

**Le numéro est lu sur le bas de la carte, agrandi.** Sur l'image entière ramenée à un million de
pixels, le numéro fait une dizaine de pixels de haut. La révision 1 en manquait quatre sur quinze :
deux `null` (le modèle y répondait le numéro du Pokédex, que le contrôle de forme refuse), `050/130`
pour `TG03/TG30` et `004/157` pour `004/167`. Le worker demande maintenant au modèle où est la
carte, découpe le bas de sa boîte et le lui montre seul, agrandi : les quinze numéros sont lus.

**Dix des quinze photos montrent une carte couchée**, et le modèle ne sait pas dire de quel côté est
son haut (interrogé, il répond toujours « en haut »). Le bas est donc lu dans un sens puis, s'il le
faut, dans l'autre : à l'envers, le modèle ne lit pas de numéro, ou en donne un auquel il ne croit
pas (`110/10`, probabilité inférieure à 0,8, contre plus de 0,9 dans le bon sens). Neuf fois sur
dix le premier sens était le bon. Le nom, lui, est lu en travers sur l'image entière, avec peu
d'assurance : cinq de ces dix cartes ont eu leur nom relu sur le haut de la carte remis droit, ce
qui fait passer sa probabilité de 0,35 à 0,97 pour `Fantyrm`, de 0,64 à 0,96 pour `Charpenti`. Le
nom d'une carte droite n'est pas relu : l'essai a donné de moins bons noms (`Arcanin` pour
`Arcanin de Hisui`).

**Le code d'extension est rendu quand le modèle en est sûr : 5 sur 12, aucun faux.** Le 12/12 de
l'évaluation ne mesurait pas une lecture : sa consigne donnait en exemple `TWMFR`, le code de 12 des
15 cartes, et le modèle recopie un exemple quand il ne lit pas (il l'a aussi répondu pour une carte
qui n'imprime aucun code). Sur l'image entière, sans cet exemple, il écrivait `TWM1A`, `TMR FR`,
`HWM FR` : 0/12. Sur le bas agrandi il écrit le plus souvent le bon code, mais pas toujours
(`H TWIN`, `E`) : le worker ne garde que ceux auxquels le modèle donne une probabilité d'au moins
0,5, et rend `null` pour les sept autres. Aucun champ illisible n'est rempli.

**La confiance sépare mieux les lectures.** Avec les seuils provisoires du backend (`OcrPolicy.ts` :
`high` à partir de 0,85 avec nom et numéro, `unidentified` sous 0,5) :

| Classe côté backend | Cartes | Dont identifiées correctement |
| --- | --- | --- |
| `high` | 13 | 13 |
| `low` | 2 | 2 (confiance de 0,67 et de 0,82) |
| `unidentified` | 0 | — |

Avec la révision 1, trois cartes arrivaient en `high`, dix en `low` (dont quatre mal lues) et deux
en `unidentified`. Quinze cartes ne suffisent pas à fixer des seuils : ils restent à recaler sur un
jeu plus large.

**Essai sur 23 autres photos.** Le dossier des photos de référence en contient 23 qui ne sont pas
annotées dans `ground_truth.json` : 18 de cartes françaises et 5 de cartes japonaises. Annotées à
la main pour la mise au point, elles ont été lues avec les quinze autres :

| Carte identifiée (nom et numéro exacts) | Worker | Worker, révision 1 |
| --- | --- | --- |
| 15 photos de référence | 15 | 10 |
| 18 autres photos de cartes françaises | 18 | 13 |
| 5 photos de cartes japonaises | 5 | 0 |

Sur ces 38 photos, 9 codes d'extension sont rendus, tous justes, et 31 cartes arrivent en `high`,
6 en `low`, 1 en `unidentified` (une carte japonaise bien lue, confiance de 0,37).

**Ces chiffres sont ceux de la mise au point, pas d'un contrôle.** Les réglages (part de la carte
découpée, seuil de 0,9, relecture du nom des seules cartes couchées) ont été choisis en regardant
ces mêmes 38 photos. Elles ne montrent que 17 cartes françaises différentes, dont 14 de la même
extension et 9 découpées dans une même photo. Aucune photo n'a été gardée de côté : le taux réel
est à mesurer sur des photos que personne n'a regardées pendant les réglages (autres réserves dans
le rapport d'évaluation).

**Une lecture prend 8 à 12 secondes.** Chaque question a son prix : 4,6 à 6,6 s pour l'image
entière, 2,6 à 3,9 s pour le bas de la carte, 2 s pour son haut. Deux questions suffisent pour une
carte droite, et pour une carte couchée dont le bas est lu du premier coup : 7,5 à 10,4 s sur les
38 photos. Une carte couchée peut en demander trois (9,3 à 12,1 s) ou quatre (13 à 15 s). Ce temps
compte le décodage de l'image, que celui de l'évaluation ne comptait pas.

**Le temps dépend autant du processeur que de la carte graphique.** Pendant que le modèle écrit sa
réponse, c'est un seul cœur du processeur qui travaille : sur le même portable, avec la
révision 1, les mêmes cartes ont pris deux fois plus longtemps quand Windows faisait tourner le
worker sur ses cœurs économes. Le worker a besoin d'un cœur rapide pour lui seul.

**La mémoire graphique est rendue après chaque question.** Les images et leurs morceaux n'ont pas
tous la même taille, et PyTorch garde en réserve la mémoire de chaque taille rencontrée : sans la
vider, cette réserve dépassait les 8 Go de la carte au bout de quelques images, et une lecture
prenait alors plus d'une minute. Vidée après chaque question, elle reste à 5,6 Go entre deux
lectures, et la carte graphique est occupée à 6,8 Go au pic (`nvidia-smi`).

Avec la révision 1, le worker a aussi été lancé tel qu'en production (`python -m app.main`,
`OCR_MODEL=qwen`, un Redis 7.4 local) et dix jobs déposés un à un, sur quatre de ces cartes :
événements `processing` puis `done`, mêmes résultats, images supprimées, file vide à la fin. Cet
essai n'a pas été refait avec la révision 2, qui ne change que le moteur.

## Limites connues

- **Ce que rend le modèle est une proposition, pas une identification.** Les 38 photos d'essai
  sont toutes bien lues, mais les réglages ont été faits sur elles (« Mesures sur les cartes de
  référence ») : sur d'autres photos, un nom ou un numéro faux peut sortir avec une confiance
  correcte. Le backend doit recouper avec le catalogue avant de proposer une carte, et
  l'utilisateur confirme toujours (contrat §6.4).
- **Une lecture prend 8 à 12 secondes, pour un objectif de 4** (CDC §4.2), et le worker traite un
  job à la fois. C'est le prix des questions en plus : la révision 1 répondait en 5 secondes, et
  n'identifiait que deux cartes sur trois. Un lot de 9 cartes demande donc une minute vingt à un
  worker seul, pour un objectif de 15 secondes et une échéance de 30 secondes côté backend
  (`OCR_JOB_TIMEOUT_MS`) : si les 9 jobs sont déposés ensemble, la plupart sont pris après leur
  échéance et répondent `JOB_EXPIRED`. À traiter avec le backend et le déploiement (échéance,
  nombre de workers, carte graphique plus rapide).
- **Une carte photographiée tête en bas n'est pas lue.** Le worker remet droite une carte couchée,
  pas une carte à l'envers : sur 8 photos d'essai retournées d'un demi-tour, aucune n'est
  identifiée. Le nom est juste une fois sur deux, le numéro est absent ou faux, un code d'extension
  a été inventé, et la confiance va de 0,00 à 0,76 : aucune n'arrive en `high`. L'orientation que
  le téléphone enregistre avec la photo, elle, est prise en compte. Piste : lire aussi le haut de
  la boîte, retourné, quand le bas ne donne pas de numéro sûr.
- **`set_code` est souvent `null`, `rarity` toujours.** Le code d'extension n'est rendu que si le
  modèle en est sûr (5 cartes de référence sur 12), parfois sans son espace (`TWMFR` pour
  `TWM FR`). Le modèle invente la rareté quand on la lui demande (une carte commune a été lue
  « Double Rare ») : elle n'est plus demandée. L'identification repose sur le nom, le numéro et la
  langue.
- **Les cartes japonaises sont lues, sans leur langue.** Le contrat ne connaît que `fr` et `en` :
  `language` vaut `null` pour une carte dont le nom est écrit en japonais, en chinois ou en coréen.
  Cinq photos de deux cartes japonaises ont été essayées, rien de plus.
- **La mémoire graphique est presque pleine** : 6,8 Go au pic sur 8. Rien d'autre ne doit utiliser
  la carte graphique du worker ; sinon le job en cours échoue avec `MODEL_UNAVAILABLE`.
- **`OCR_MODEL` vaut `stub` par défaut.** Un déploiement qui oublie de le mettre à `qwen` répond la
  carte d'exemple à chaque scan, sans erreur. Le log `Worker started` donne le moteur chargé.
- **Un job que personne ne prend reste dans `ocr:jobs`.** Le worker supprime une entrée quand il
  l'acquitte ; tant qu'aucun worker ne tourne, les jobs déposés s'accumulent. Si un second groupe
  devait lire ce flux un jour, la suppression à l'acquittement serait à revoir.
- **L'image est supprimée même après une erreur réessayable.** Le contrat (§2) demande de supprimer
  l'image sur toute erreur, et prévoit (§6.2) que le backend réessaie `MODEL_UNAVAILABLE` et
  `INFERENCE_FAILED`. Pour réessayer, le backend doit donc écrire l'image à nouveau, sinon le second
  essai répond `IMAGE_NOT_FOUND`. À trancher avec le backend.
- **Un job repris est rejoué en entier**, sauf si son `result.json` est déjà écrit : le traitement
  doit rester rejouable sans effet de bord.
- **Un job repris à un worker arrêté a peu de temps devant lui.** Avec les valeurs par défaut, la
  reprise intervient après 20 secondes, pour une échéance à 30 secondes côté backend : il reste une
  dizaine de secondes pour le terminer. Passé l'échéance, le worker répond `JOB_EXPIRED` et supprime
  l'image. `OCR_CLAIM_MIN_IDLE` ne doit pas descendre sous la durée de la plus longue inférence :
  8 à 12 secondes mesurées avec le vrai modèle, 15 pour la plus longue, et 5 de plus quand la
  première question est posée deux fois. Le défaut de 20 secondes ne garde donc presque plus de
  marge ; il est à relever sur un processeur plus lent, avec l'échéance du backend.
- **Le nom du worker doit survivre à un redémarrage** pour qu'il retrouve aussitôt ses jobs. Si le
  nom change (pod recréé sous un autre nom), ses jobs sont repris comme ceux d'un worker arrêté,
  après `OCR_CLAIM_MIN_IDLE`.
- **Droits sur le volume à vérifier au déploiement** (COLLR-749) : le worker doit pouvoir écrire dans
  `jobs/{job_id}/` et y supprimer l'image, le backend doit pouvoir supprimer `result.json`.
- **Noms des flux et du groupe à confirmer** avec le backend (contrat §3).
