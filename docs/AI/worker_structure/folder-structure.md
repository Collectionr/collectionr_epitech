# Organisation des dossiers — Workflow IA (Worker OCR + Redis + Shared Volume)

> **Statut : mis à jour le 4 décembre 2026 (COLLR-736), après l'intégration du modèle dans le worker.**
>
> Ce que s'échangent le Backend et le Worker OCR (messages Redis, fichiers du Shared Volume, statuts, erreurs, nettoyage) est décrit à **un seul endroit** : le [contrat Backend ↔ Worker OCR](../workflow/contrat-backend-worker-ocr.md). En cas de différence avec ce document, **le contrat fait foi**.
>
> Ce document ne décrit plus que **l'emplacement** du code, de la configuration et des fichiers du pipeline OCR. Les sections 2, 4 et 6 de la « première vision » sont remplacées par un renvoi vers le contrat ; leur numéro est conservé parce que le contrat les cite.

---

## But du document

Ce document indique où se trouve chaque élément qui fait fonctionner ensemble le **Backend**, le **Worker OCR** et **Redis** autour du volume partagé : dossiers de code, manifests de déploiement, documentation de référence.

Il ne décrit ni le format des messages, ni celui de `result.json`, ni les statuts : pour cela, lire le contrat.

---

## 1. Vue d'ensemble du workflow

| Élément | Emplacement dans le dépôt | Rôle dans un scan |
|---|---|---|
| Backend (NestJS) | [`backend/src/modules/scan/`](../../../backend/src/modules/scan) | À venir (COLLR-420) : génère le `job_id`, dépose l'image dans le Shared Volume, crée le job dans Redis OCR, lit le statut puis le résultat. Aujourd'hui, le module ne contient que le contrat (types, validation, règles). |
| Worker OCR (Python) | [`microservices/worker-ocr/`](../../../microservices/worker-ocr) | Lit le job et l'image, fait tourner le modèle, écrit le résultat dans le Shared Volume, publie le statut, supprime l'image |
| Redis OCR | [`devops/k3s/redis-ocr.yaml`](../../../devops/k3s/redis-ocr.yaml) | Transporte les jobs et les statuts, jamais le résultat |
| Shared Volume | [`devops/k3s/shared-volume-ocr.yaml`](../../../devops/k3s/shared-volume-ocr.yaml) | Contient les fichiers temporaires d'un job : l'image et le résultat |
| Contrat | [`docs/AI/workflow/contrat-backend-worker-ocr.md`](../workflow/contrat-backend-worker-ocr.md) | Référence unique des échanges entre le Backend et le Worker OCR |
| Exemples JSON | [`docs/AI/workflow/exemples-contrat-ocr/`](../workflow/exemples-contrat-ocr) | Exemples des trois documents du contrat, utilisés comme fixtures par les tests du Backend et du Worker OCR |

Le déroulé d'un scan, étape par étape, est dans le [contrat §2](../workflow/contrat-backend-worker-ocr.md#2-vue-densemble).

---

## 2. Structure du Shared Volume

L'arborescence d'un job (`jobs/{job_id}/`), le nom des fichiers, qui les écrit et qui les supprime : [contrat §4](../workflow/contrat-backend-worker-ocr.md#4-shared-volume).

Ce qui relève de l'emplacement :

- Le volume est le PersistentVolumeClaim `shared-volume-ocr` ([`devops/k3s/shared-volume-ocr.yaml`](../../../devops/k3s/shared-volume-ocr.yaml)).
- Côté Backend, il est monté sur `/data/ocr` ([`devops/k3s/backend.yaml`](../../../devops/k3s/backend.yaml)) et ce chemin est transmis à l'application par la variable `OCR_SHARED_DIR` ([`devops/k3s/backend-config.yaml`](../../../devops/k3s/backend-config.yaml)).
- Côté Worker OCR, aucun manifest n'existe encore : le worker n'est pas déployé. Il montera le même volume, à l'endroit de son choix, puisque les chemins du contrat sont relatifs à la racine du volume. Il reçoit cet endroit par sa propre variable `OCR_SHARED_DIR`.
- Procédure de test du volume : section « Volume partagé OCR » de [`devops/README.md`](../../../devops/README.md). Sa description du volume (fichiers nommés en UUID à la racine, nettoyage sous 24 h) date d'avant le contrat et doit être corrigée côté DevOps : pour l'arborescence et le nettoyage, c'est le contrat ([§4](../workflow/contrat-backend-worker-ocr.md#4-shared-volume) et [§7](../workflow/contrat-backend-worker-ocr.md#7-pannes-redelivery-et-nettoyage)) qui fait foi.

---

## 3. Structure du Worker OCR

Le Worker OCR vit dans le dépôt principal, sous [`microservices/worker-ocr/`](../../../microservices/worker-ocr), à côté du microservice TCG. Il n'y a ni dépôt `collectionr-workers` séparé, ni dossier `workers/ocr/`.

Le worker (socle COLLR-729, modèle COLLR-736) a la structure suivante :

```
microservices/worker-ocr/
├── app/
│   ├── main.py          ← point d'entrée : configuration, câblage, arrêt propre
│   ├── core/            ← configuration validée, logs JSON, client Redis
│   ├── jobs/            ← documents du contrat, file des jobs, statuts, fichiers du volume, cycle de vie d'un job
│   └── inference/       ← moteurs d'inférence : le modèle Qwen2.5-VL, son prompt, le post-traitement, et un moteur factice
├── scripts/             ← test manuel du worker, sans Backend
├── tests/               ← miroir de app/ et de scripts/, plus les tests sur les cartes de référence (tests/reference/)
└── Models/              ← notebooks d'évaluation des modèles OCR (PaddleOCR, Qwen2.5-VL)
```

Le détail du code (fichiers, variables d'environnement, commandes) est dans le [README du worker](../../../microservices/worker-ocr/README.md) ; ce document ne le recopie pas.

Le worker applique le contrat : il prend les jobs dans Redis OCR, écrit `result.json` dans le Shared Volume, publie les statuts dans Redis et supprime l'image. L'inférence est faite par le modèle retenu, Qwen2.5-VL (COLLR-736), chargé une fois au démarrage ; un moteur factice le remplace pour les essais sans carte graphique (`OCR_MODEL`).

**Correspondance avec la première vision** :

| Rôle | Première vision | Emplacement retenu |
|---|---|---|
| Écouter Redis et prendre les jobs | `workers/ocr/consumer.py` | `app/jobs/` |
| Charger le modèle et analyser l'image | `workers/ocr/inference.py` | `app/inference/qwen_model.py` (chargement, découpe de l'image, inférence) et `app/inference/qwen_engine.py` (déroulé d'une lecture : l'image entière, puis le bas de la carte agrandi) |
| Structurer le résultat brut | `workers/ocr/postprocessing.py` | `app/inference/postprocessing.py` (contrôle de chaque champ, score de confiance) ; les consignes données au modèle sont dans `app/inference/prompt.py` |
| Lire et écrire dans le Shared Volume | `workers/ocr/volume.py` | `app/jobs/volume.py` |
| Connexion Redis, configuration | `shared/redis_client.py`, `shared/config.py` | `app/core/` |
| Connexion PostgreSQL | `shared/db.py` | Retirée : le worker n'écrit pas en base pour le scan unitaire ([contrat §1](../workflow/contrat-backend-worker-ocr.md#1-principes)) |
| Image Docker du worker | `docker/Dockerfile.ocr` | Pas encore écrite (COLLR-749) |
| Worker de grading | `workers/grading/` | Absent du dépôt : le grading est prévu en V2, dans un pipeline séparé (A03 §4.2) |

---

## 4. Structure des messages Redis

Les files, le format du job et de l'événement de statut, les statuts et les codes d'erreur sont dans le contrat :

- files Redis : [§3](../workflow/contrat-backend-worker-ocr.md#3-redis-ocr) ;
- message de job : [§5.1](../workflow/contrat-backend-worker-ocr.md#51-job-backend--worker--ocrjobs) ;
- événement de statut : [§5.2](../workflow/contrat-backend-worker-ocr.md#52-événement-de-statut-worker--backend--ocrevents) ;
- fichier résultat : [§5.3](../workflow/contrat-backend-worker-ocr.md#53-fichier-résultat-worker--backend--jobsjob_idresultjson) ;
- statuts, codes d'erreur et délais : [§6](../workflow/contrat-backend-worker-ocr.md#6-statuts-erreurs-et-décisions-du-backend).

Ce qui relève de l'emplacement : Redis OCR est une instance dédiée au pipeline OCR, distincte de Redis TCG ([`devops/k3s/redis-ocr.yaml`](../../../devops/k3s/redis-ocr.yaml)).

---

## 5. Organisation globale des dossiers du projet

Tout est dans le même dépôt :

```
(racine du dépôt)
│
├── backend/
│   └── src/modules/scan/                     ← côté Backend du contrat (types, validation, règles)
│
├── microservices/
│   └── worker-ocr/                           ← Worker OCR (§3)
│
├── devops/
│   └── k3s/
│       ├── redis-ocr.yaml                    ← Redis OCR
│       ├── shared-volume-ocr.yaml            ← Shared Volume (PersistentVolumeClaim)
│       ├── backend.yaml                      ← montage du volume côté Backend
│       ├── backend-config.yaml               ← variable OCR_SHARED_DIR
│       └── tests/
│           └── test-shared-volume-ocr.yaml   ← test du montage avec deux pods
│
├── .github/
│   └── workflows/
│       └── worker-ocr-ci.yaml                ← CI du Worker OCR
│
└── docs/
    └── AI/
        ├── workflow/
        │   ├── contrat-backend-worker-ocr.md ← référence des échanges
        │   └── exemples-contrat-ocr/         ← exemples JSON du contrat
        └── worker_structure/
            └── folder-structure.md           ← ce document
```

Le contenu du Shared Volume à l'exécution est décrit dans le [contrat §4](../workflow/contrat-backend-worker-ocr.md#4-shared-volume).

---

## 6. Cycle de vie complet d'un job OCR

Voir le contrat :

- déroulé nominal, de la réception de l'image au nettoyage : [§2](../workflow/contrat-backend-worker-ocr.md#2-vue-densemble) ;
- statuts et transitions : [§6.1](../workflow/contrat-backend-worker-ocr.md#61-statuts-côté-backend) ;
- pannes, messages livrés deux fois et nettoyage de secours : [§7](../workflow/contrat-backend-worker-ocr.md#7-pannes-redelivery-et-nettoyage).

---

## 7. Points à valider par les tests

Le contrat répond à plusieurs questions de la première vision : le format de `result.json` (§5.3), les statuts (§6.1), le nommage des dossiers par `job_id` (§4) et le comportement quand le worker plante en cours de traitement (§7).

Ce qui reste à confirmer par un test réel :

| Point à tester | Où on en est |
|---|---|
| Montage du Shared Volume depuis deux pods | Vérifié au niveau de l'infrastructure avec deux pods de test ([`test-shared-volume-ocr.yaml`](../../../devops/k3s/tests/test-shared-volume-ocr.yaml), rejoué par la CI `infra-ci.yaml`). À refaire avec le vrai Backend et le vrai worker, qui doit pouvoir écrire dans le volume (contrat §4). |
| Latence du volume | Le délai entre l'écriture du résultat par le worker et sa lecture par le Backend n'a pas été mesuré. |
| Files Redis | Les noms des files et le choix de Redis Streams sont une proposition du contrat (§3). Le worker les applique et a été essayé sur un Redis réel avec un producteur de test ; il reste à l'essayer avec le vrai Backend. |
| Délais, reprises, seuils de confiance | Valeurs de réglage, à fixer après des mesures avec le modèle retenu (contrat §6.3 et §6.4). |
| Nettoyage en cas d'erreur ou de timeout | Les règles sont posées (contrat §7). Côté worker, ses tests les couvrent ; aucun test de bout en bout avec le Backend ne les a encore vérifiées. |

> Toute modification issue de ces tests se répercute d'abord dans le contrat. Ce document n'est à mettre à jour que si un emplacement change.
