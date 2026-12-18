# DevOps — CollectionR

Documentation opérationnelle pour l'équipe Cloud/DevOps : scripts d'installation, manifests Kubernetes, conventions techniques.

> 🆕 **Nouveau dans le projet ?** Commence par le guide [ONBOARDING.md](./ONBOARDING.md) : installation, routine quotidienne, erreurs fréquentes.

---

## Sommaire

**Démarrer**

1. [Démarrage rapide](#démarrage-rapide)
2. [Secrets à créer avant de déployer](#secrets-à-créer-avant-de-déployer)
3. [Lancer les services](#lancer-les-services-deploysh)
   - [Mode code (devs Front + Back)](#mode-code-devs-front--back)

**Les services**

4. [Backend](#backend-backend)
5. [Migrations Prisma](#migrations-prisma)
6. [Purge RGPD quotidienne des comptes](#purge-rgpd-quotidienne-des-comptes-purge-comptes)
7. [Frontend](#frontend)
8. [Microservice TCG](#microservice-tcg-tcg)
9. [Redis OCR et Redis TCG (files d'attente)](#redis-ocr-et-redis-tcg-files-dattente)
10. [Volume partagé OCR](#volume-partagé-ocr-shared-volume-ocr)

**Sécurité**

11. [Sécurité des Pods](#sécurité-des-pods)
12. [Accès nominatifs (cluster partagé)](#accès-nominatifs-cluster-partagé)

**CI/CD**

13. [CI / CD](#ci--cd) (workflows, Gitleaks et Fail-Fast)

**Outils et conventions**

14. [Debug : suivre les logs avec Stern](#debug--suivre-les-logs-avec-stern)
15. [Convention de labels Kubernetes](#convention-de-labels-kubernetes)

---

## Démarrage rapide

Pour un poste neuf, dans cet ordre :

1. **Installer K3s** avec le script de ton OS : `devops/scripts/setup-local.sh` (Linux), `setup-wsl2.sh` (Windows/WSL2) ou `setup-macos.sh` (macOS).
2. **Créer les Secrets** → [Secrets](#secrets-à-créer-avant-de-déployer)
3. **Construire et importer les images** → [Backend](#backend-backend), [Migrations Prisma](#migrations-prisma) (image tools) et [Frontend](#frontend)
4. **Lancer les services** : `./devops/scripts/deploy.sh --light` (les tables sont créées au passage)

Vérifier : `./devops/scripts/deploy.sh --status`

---

## Secrets à créer avant de déployer

Les Secrets ne sont jamais versionnés. Chaque membre les crée une fois sur son poste, **avant** les `kubectl apply`.
Les mots de passe sont générés automatiquement : personne n'a besoin de les choisir ni de les noter.

### Créer les Secrets

Sur un cluster neuf, crée d'abord le namespace (sinon : `namespaces "development" not found`) :

```bash
kubectl apply -f devops/k3s/namespace.yaml
```

```bash
# PostgreSQL
kubectl create secret generic postgresql-credentials --namespace development --from-literal=POSTGRES_USER=collectionr --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 16)" --from-literal=POSTGRES_DB=collectionr_dev

# Redis OCR
kubectl create secret generic redis-ocr-credentials --namespace development --from-literal=password="$(openssl rand -hex 24)"

# Redis TCG
kubectl create secret generic redis-tcg-credentials --namespace development --from-literal=password="$(openssl rand -hex 24)"

# Backend (JWT)
kubectl create secret generic backend-credentials --namespace development --from-literal=JWT_SECRET="$(openssl rand -hex 32)"
```

### Vérifier qu'ils existent

```bash
kubectl get secrets --namespace development
```

### Relire un mot de passe (si besoin, pour lancer un service hors cluster)

```bash
# PostgreSQL
kubectl get secret postgresql-credentials --namespace development -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d; echo

# Redis OCR
kubectl get secret redis-ocr-credentials --namespace development -o jsonpath='{.data.password}' | base64 -d; echo

# Redis TCG
kubectl get secret redis-tcg-credentials --namespace development -o jsonpath='{.data.password}' | base64 -d; echo
```

> ⚠️ Ne jamais modifier le Secret PostgreSQL après le premier démarrage : la base garde l'ancien mot de passe et la connexion échoue.
> ⚠️ Toujours utiliser `-hex` (et non `-base64`) : les caractères `/`, `+`, `=` cassent les URL de connexion.

---

## Lancer les services (`deploy.sh`)

Depuis n'importe quel dossier du repo, après avoir créé les Secrets et importé les images :

```bash
./devops/scripts/deploy.sh --light   # PostgreSQL + Redis OCR + Redis TCG + Backend (postes 8 Go)
./devops/scripts/deploy.sh           # profil complet (+ Frontend + Microservice TCG)
./devops/scripts/deploy.sh --status  # affiche le mode actuel, sans rien relancer
./devops/scripts/deploy.sh --help    # aide
```

Ce que fait le script :
- Refuse de tourner si le cluster actif est un cluster k3d.
- Vérifie les Secrets avant de déployer, et indique ceux qui manquent.
- Mémorise le mode choisi (lu par `--status`). En `--light`, retire ce qui n'appartient qu'au profil complet.
- Teste `/health` automatiquement à la fin.
- En cas d'erreur, indique l'étape qui a échoué et quoi vérifier.

Code de sortie : `0` = tout est prêt et `/health` répond · `1` = problème (message d'aide affiché).
Sur un cluster neuf, `--status` indique simplement qu'aucun déploiement n'a encore été fait.

Test manuel, à tout moment :
```bash
curl -H "Host: api.collectionr.localhost" http://localhost/health
```

> Les Workers (OCR, TCG) seront ajoutés au profil en Beta.

### Mode code (devs Front + Back)

Pour coder avec rechargement automatique, Front et Back tournent avec `npm` sur ta machine.
PostgreSQL et les deux Redis restent dans le cluster, joignables par 3 tunnels
(Redis TCG sur `localhost:6380`, car 6379 est déjà pris par Redis OCR) :

    ./devops/scripts/dev.sh

Détails pas à pas : [ONBOARDING.md — Mode code](./ONBOARDING.md#6-mode-code-devs-front--back).

---

## Backend (`backend`)

Image construite en local (pas de registre pour l'instant), depuis la racine du repo :

```bash
docker build -t collectionr-backend:dev backend/
docker save collectionr-backend:dev | sudo k3s ctr images import -
kubectl apply -f devops/k3s/backend.yaml
```

> ⚠️ macOS (Rancher Desktop / OrbStack) : la commande d'import (`k3s ctr images import`) ne fonctionne pas. Les images Docker sont souvent visibles directement par Kubernetes.
<!-- TODO : vérifier la procédure exacte sur le poste Mac de l'équipe. -->

- Prérequis : les Secrets `postgresql-credentials`, `redis-ocr-credentials` et `backend-credentials` (voir "Secrets").
- Test : `curl -H "Host: api.collectionr.localhost" http://localhost/health`
- ⚠️ `NODE_ENV=production` dans le conteneur : sinon le Backend cherche `pino-pretty` (dépendance de dev absente de l'image) et plante. Le niveau de logs reste réglé par `LOG_LEVEL`.
- Tag `:dev` (pas `:latest`), pour que K3s utilise l'image locale au lieu de la chercher sur Internet.
- **Réglages non secrets** (niveau de logs, CORS, limites…) : ConfigMap `backend-config`, dans `devops/k3s/backend-config.yaml`.
  Pour en changer un : modifier le fichier, `kubectl apply -f devops/k3s/backend-config.yaml`, puis
  `kubectl rollout restart deployment/backend --namespace development` (un Pod ne relit pas son ConfigMap tout seul).
  `deploy.sh` l'applique automatiquement. Les mots de passe restent dans les Secrets.
- Le Pod tourne en utilisateur non-root (`runAsUser: 1000`) avec `fsGroup: 1000`, pour garder le droit d'écrire dans le volume partagé OCR sur tout type de stockage.

---

## Migrations Prisma

Les migrations créent et mettent à jour les tables de la base. Elles sont lancées par un **Job Kubernetes**
(`devops/k3s/migrations-prisma.yaml`), avec l'image **tools** du Backend : l'image de l'API ne contient pas l'outil Prisma.

**Une fois par poste, et à chaque nouvelle migration de l'équipe Back** : construire et importer l'image tools (depuis la racine du repo) :
```bash
docker build --target tools -t collectionr-backend-tools:dev backend/ 2>&1 | tail -3
docker save collectionr-backend-tools:dev | sudo k3s ctr images import -
```
✅ `Successfully tagged collectionr-backend-tools:dev` (ou `naming to …`), puis `… saved`.

Ensuite, **`deploy.sh` lance les migrations tout seul**, juste après PostgreSQL : ✅ `Migrations Prisma à jour`.
Sans l'image, il affiche un avertissement et continue (pas d'échec).

Relancer à la main, sans tout redéployer :
```bash
kubectl delete job migrations-prisma --namespace development --ignore-not-found && kubectl apply -f devops/k3s/migrations-prisma.yaml
kubectl wait --for=condition=complete job/migrations-prisma --namespace development --timeout=180s
kubectl logs --namespace development job/migrations-prisma
```
✅ `condition met`, puis `No pending migrations to apply.` (ou la liste des migrations appliquées).
Sans risque à relancer : une migration déjà appliquée est ignorée. Le Job et ses logs restent visibles 24 h.

### Données de test (seeds)

Rôles, catalogue (3 sets) et 10 comptes de démo avec une collection chacun (comptes : ONBOARDING §3.5).
Un Job **lancé à la main uniquement**, jamais par `deploy.sh` : les comptes de démo ont un mot de passe connu.
Même image tools que les migrations, qui doivent être passées avant.
```bash
kubectl delete job seed-demo --namespace development --ignore-not-found && kubectl apply -f devops/k3s/seed-demo.yaml
kubectl wait --for=condition=complete job/seed-demo --namespace development --timeout=300s
kubectl logs --namespace development job/seed-demo
```
✅ `condition met`, puis `Demo data seeded (new rows only): 10 users, 10 collections, …`.
Relançable sans risque : il n'ajoute que ce qui manque (2e lancement → `0 users`).

> ⚠️ Ne jamais le lancer sur une base qui contient de vraies données.

### Depuis le poste, via un tunnel (méthode de secours)

Prérequis : Node.js installé.

**Terminal 1** — ouvrir le tunnel (le laisser ouvert) :
```bash
kubectl port-forward -n development svc/postgresql 5432:5432
```

**Terminal 2** — depuis la racine du repo :
```bash
cd backend
npm ci
export DATABASE_URL="postgresql://collectionr:$(kubectl get secret postgresql-credentials -n development -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d)@localhost:5432/collectionr_dev"
npx prisma migrate deploy
SEED_DEMO_DATA=true npm run prisma:seed   # seulement si tu veux les données de test
unset DATABASE_URL
```

Puis `Ctrl+C` dans le terminal 1.

Vérifier : `kubectl exec -n development postgresql-0 -- psql -U collectionr -d collectionr_dev -c '\dt'`

---

## Purge RGPD quotidienne des comptes (`purge-comptes`)

Un **CronJob** anonymise chaque jour, à **02:30 UTC**, les comptes dont la date de purge est passée (suppression demandée
il y a 30 jours, RGPD Art. 17 · S04 §7). Il lance la commande du Backend `npm run purge:accounts`, avec **la même image et
la même configuration que l'API** (`devops/k3s/purge-comptes.yaml`). `deploy.sh` l'applique dans les deux profils.

- Prérequis : une image Backend qui contient la commande (construite **après le 27/11/2026**), et les migrations à jour (voir
  « Migrations Prisma »).
- Si tu modifies l'environnement de `backend.yaml` (nouvelle variable, nouveau Secret), **reporte-le dans `purge-comptes.yaml`**.
- Poste éteint à 02:30 : la purge part au prochain démarrage de K3s (jusqu'à 23 h plus tard).

Lancer la purge à la main :
```bash
kubectl create job --from=cronjob/purge-comptes purge-comptes-manuel --namespace development
```
✅ `job.batch/purge-comptes-manuel created`

Lire le résultat :
```bash
kubectl get jobs --namespace development --selector app.kubernetes.io/name=purge-comptes
stern --namespace development purge-comptes --since 1h --no-follow
```
✅ Le Job affiche `Complete`, et les logs contiennent `Account purge finished: anonymized=… failed=0`.
❌ `Failed` : au moins un compte n'a pas pu être anonymisé, ou la purge n'a pas pu démarrer (base injoignable…). Le compte
reste à purger et sera repris au passage suivant. Lire les logs pour la cause.

Avant de relancer à la main, supprimer le Job précédent (le nom doit être libre) :
```bash
kubectl delete job purge-comptes-manuel --namespace development
```

---

## Frontend

Image construite en local, depuis la racine du repo (le contexte est `frontend/`, car le Dockerfile utilise `packages/shared`) :

```bash
docker build -f frontend/apps/web/Dockerfile -t collectionr-frontend:dev frontend/
docker save collectionr-frontend:dev | sudo k3s ctr images import -
./devops/scripts/deploy.sh          # le profil complet inclut le Frontend
```

> ⚠️ macOS (Rancher Desktop / OrbStack) : la commande d'import (`k3s ctr images import`) ne fonctionne pas. Les images Docker sont souvent visibles directement par Kubernetes.
<!-- TODO : vérifier la procédure exacte sur le poste Mac de l'équipe. -->

- Site : `http://collectionr.localhost` — l'API est appelée sur la même adresse (`/api/v1/...`, variable de build `VITE_API_BASE_URL`), l'Ingress envoie `/api` vers le Backend.
- Seule l'appli **web** est déployée : l'appli mobile (`apps/mobile`) tourne sur téléphone/émulateur.
- Port `8080`, utilisateur non-root (`nginx-unprivileged`, uid `101`).
- Test : `curl -H "Host: collectionr.localhost" http://localhost/healthz`
> ⚠️ **Windows/WSL2** : si le navigateur n'affiche rien, ouvrir un tunnel vers Traefik (terminal à laisser ouvert) :
> `kubectl port-forward -n kube-system svc/traefik 8081:80`
> puis ouvrir `http://collectionr.localhost:8081`.

---

## Microservice TCG (`tcg`)

Image construite en local, depuis la racine du repo :

```bash
docker build -t collectionr-tcg:dev microservices/tcg/
docker save collectionr-tcg:dev | sudo k3s ctr images import -
./devops/scripts/deploy.sh          # le profil complet inclut le Microservice TCG
```

> ⚠️ macOS (Rancher Desktop / OrbStack) : pas d'import, comme pour le Backend.

- **Service interne** : appelé par le Backend, jamais exposé aux clients, donc **pas d'Ingress**.
  Adresse dans le cluster : `http://tcg.development.svc.cluster.local:8000`.
- **Profil complet seulement, et optionnel** pour l'instant : si l'image `collectionr-tcg:dev` est absente, `deploy.sh` le
  saute avec un avertissement au lieu d'échouer. Il deviendra obligatoire, et passera dans `--light`, quand le Backend l'appellera.
- Même base PostgreSQL que le Backend (Secret `postgresql-credentials`). Il ne crée ni ne migre aucune table.
- ⚠️ `APP_ENV=dev` dans le ConfigMap `tcg-config` : l'image démarre en `staging` par défaut, ce qui désactive `/docs` et `/openapi.json`.
- Port `8000`, utilisateur non-root (uid `10001`). `/health` est hors préfixe : `200` si PostgreSQL répond, `503` sinon.
- Probes : `readiness` sur `/health` (plus de trafic si PostgreSQL est en panne), `liveness` sur le port (pas de
  redémarrage en boucle pendant une panne de PostgreSQL).
- Redis TCG n'est pas encore utilisé par le code : `REDIS_URL` sera ajouté quand le microservice le branchera.
- Détails du service (variables, logs) : [`microservices/tcg/README.md`](../microservices/tcg/README.md).

Tester, **terminal 1** (tunnel à laisser ouvert) :
```bash
kubectl port-forward -n development svc/tcg 8000:8000
```
**Terminal 2** :
```bash
curl -i http://localhost:8000/health
```
✅ `HTTP/1.1 200 OK` et `"status":"ok"`. Documentation de l'API : `http://localhost:8000/docs` dans le navigateur.

---

## Redis OCR et Redis TCG (files d'attente)

Deux Redis séparés servent de **files d'attente** : Redis OCR entre le Backend et le Worker OCR (contrat :
`docs/AI/workflow/contrat-backend-worker-ocr.md`), Redis TCG pour les futurs Workers TCG
(`devops/k3s/redis-ocr.yaml`, `devops/k3s/redis-tcg.yaml`). Pas de stockage métier : la source de vérité reste PostgreSQL.

- Protégés par mot de passe (Secrets `redis-ocr-credentials`, `redis-tcg-credentials`), persistants (`--appendonly yes`,
  volume dédié), internes au cluster (aucun Ingress). En mode code : `dev.sh` (Redis OCR sur `localhost:6379`,
  Redis TCG sur `localhost:6380`).
- **File pleine = écritures refusées, rien n'est perdu** : `--maxmemory 200mb` (sous la limite Kubernetes de 256 Mi)
  et `--maxmemory-policy noeviction`. Une fois plein, Redis répond
  `OOM command not allowed when used memory > 'maxmemory'` au lieu d'effacer des jobs ou d'être arrêté par Kubernetes.
  Le Backend doit traduire cette erreur en `503` (service saturé).

Vérifier les réglages :
```bash
kubectl exec -n development redis-ocr-0 -- redis-cli CONFIG GET maxmemory-policy
```
✅ `noeviction`

---

## Volume partagé OCR (`shared-volume-ocr`)

Volume d'échange d'images entre le Backend et le Worker OCR.

- Monté **uniquement** sur 2 services :
  - **Backend** : écrit l'image envoyée par l'utilisateur.
  - **Worker OCR** : lit l'image, puis la **supprime** après traitement.
- Chemin de montage : `/data/ocr`, transmis à l'application par la variable `OCR_SHARED_DIR`.
  La valeur de la variable doit être identique au `mountPath`.
- Fichiers nommés en UUID (ex. `/data/ocr/3f2a9c1e-...`) : pas de collision entre deux scans, noms impossibles à deviner.
- Le volume n'est **pas** un stockage permanent : aucun fichier ne doit rester plus de 24h.
  Un nettoyage automatique de secours (CronJob) est prévu, au cas où un worker plante.
- Fonctionne en local (1 nœud). En Staging multi-nœuds, prévoir un stockage `ReadWriteMany`.

### Tester le volume

Deux Pods de test simulent le Backend (`test-ocr-writer`) et le Worker OCR (`test-ocr-reader`).

```bash
# 1. Lancer les Pods de test
kubectl apply -f devops/k3s/tests/test-shared-volume-ocr.yaml

# 2. Le "Backend" écrit un fichier
kubectl exec -n development test-ocr-writer -- sh -c 'echo carte > $OCR_SHARED_DIR/$(cat /proc/sys/kernel/random/uuid)'

# 3. Le "Worker" voit le fichier
kubectl exec -n development test-ocr-reader -- ls /data/ocr

# 4. Le "Worker" supprime le fichier (rien ne doit s'afficher)
kubectl exec -n development test-ocr-reader -- sh -c 'rm /data/ocr/* && ls /data/ocr'

# 5. Vérifier que seuls les 2 Pods de test utilisent le volume
kubectl describe pvc shared-volume-ocr -n development

# 6. Nettoyer (le PVC reste en place)
kubectl delete -f devops/k3s/tests/test-shared-volume-ocr.yaml
```

> ⚠️ Pour modifier le fichier de test, supprimer d'abord les Pods (`kubectl delete -f ...`) : un Pod existant ne peut pas changer de montage.

---

## Sécurité des Pods

Le namespace `development` applique la baseline sécurité S01 (COLLR-536) et un compte de service par application
(COLLR-538). Deux protections sont automatiques :

- **Le règlement Pod Security** (étiquettes de `namespace.yaml`) : `enforce: baseline` fait **refuser** par Kubernetes
  tout Pod privilégié, avec accès au PC hôte (`hostPath`, `hostNetwork`) ou avec des droits Linux ajoutés.
  `warn: restricted` **avertit** de ce qui pourrait encore être durci, sans rien bloquer.
- **Le compte `default` verrouillé** par `deploy.sh` (juste après la création du namespace) : un Pod qui ne déclare pas
  son propre compte ne reçoit aucun jeton, donc aucun accès à l'API Kubernetes.

### Le warning PostgreSQL au déploiement : normal

`deploy.sh` affiche à chaque fois :
```
Warning: would violate PodSecurity "restricted:latest": unrestricted capabilities (container "postgresql" ...), runAsNonRoot != true ...
statefulset.apps/postgresql configured
```
**C'est attendu, rien à faire.** L'image officielle de PostgreSQL démarre en root pour préparer son dossier de données :
c'est l'écart justifié de la baseline (à réévaluer en Staging). `configured` confirme que le déploiement est accepté.

⚠️ Si un **autre** service apparaît dans ce warning, son manifest n'est pas durci : appliquer le modèle ci-dessous.

### Ajouter un nouveau service : le modèle à copier

Tout nouveau manifest (Worker OCR, Workers TCG…) reprend ces réglages, comme Backend, TCG ou Redis :

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: mon-service                  # un compte par service, au même nom
  namespace: development
automountServiceAccountToken: false  # aucun accès à l'API Kubernetes
---
# … dans le Deployment / StatefulSet, sous spec.template.spec :
      serviceAccountName: mon-service
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000                # l'utilisateur prévu par l'image (voir son Dockerfile)
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: mon-service
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
```

Aucun Role ni RoleBinding : un service qui n'appelle pas l'API Kubernetes n'a besoin d'aucun droit.

### Vérifier

Quels Pods n'atteignent pas encore le niveau le plus strict (rien n'est modifié, `--dry-run`) :
```bash
kubectl label namespace development pod-security.kubernetes.io/enforce=restricted --overwrite --dry-run=server
```
✅ Seul `postgresql-0` apparaît.

Un compte n'a aucun droit (exemple avec le Backend) :
```bash
kubectl auth can-i get secrets --namespace development --as=system:serviceaccount:development:backend
```
✅ `no`

---

## Accès nominatifs (cluster partagé)

Chaque membre a **son propre badge** pour se connecter à un cluster **partagé** (Staging) : on sait qui fait quoi, et chacun
n'a que les droits utiles (C01 §4.1, S06 §3.3). **Inutile sur ton K3s local** : tu y es déjà administrateur.

Le badge est un certificat **gratuit**, signé par le cluster lui-même. Il contient ton prénom et ton groupe :

| Groupe | Pour qui | Droits (`devops/k3s/rbac-equipe.yaml`) |
|---|---|---|
| `dev` | Back, Front, IA | Lecture seule dans `development` : Pods, logs, tunnels. **Pas** les Secrets, aucune modification, pas d'`exec` |
| `devops` | Cloud / DevOps, et le chef de projet (admin de secours) | Tous les droits |

On ne modifie **jamais** l'application à la main dans le cluster : les changements passent par une PR et la CI/CD.
Le badge sert à **observer** (dev) ou à **intervenir sur un incident** (devops).

### Obtenir son badge

Tout passe par **un ticket Jira `[BADGE]`**, du début à la fin : voir [docs/conventions/demandes-devops.md](../docs/conventions/demandes-devops.md)
(champs du ticket, déroulement). Ta **clé privée ne quitte jamais ton poste** : seuls des fichiers publics passent par le ticket.

| Étape | Qui | Quoi |
|---|---|---|
| 1 | Toi | Ouvrir le ticket `[BADGE] Accès Staging — lea` |
| 2 | Toi | Créer ta demande de badge et la joindre au ticket |
| 3 | DevOps | Vérifier, signer, joindre ton badge au ticket |
| 4 | Toi | Installer ton badge et confirmer dans le ticket |
| 5 | DevOps | Clôturer le ticket |

> Sous Windows (WSL2), le navigateur télécharge dans `/mnt/c/Users/ton-nom-windows/Downloads` : remplace `~/Downloads` par ce chemin.

**1. Toi : ouvrir le ticket** `[BADGE] Accès Staging — lea`, selon la convention.

**2. Toi : créer ta demande** (prénom en minuscules ; groupe `dev` ou `devops`) :
```bash
./devops/scripts/creer-acces-nominatif.sh demande lea dev
```
✅ `[OK] Demande créée : ~/.kube/collectionr/lea.csr`

Joins `lea.csr` au ticket (fichier public, sans secret). **Ne joins jamais `lea.key`.**

**3. DevOps : vérifier, puis signer.** Avant de signer, vérifier dans le ticket :

1. **L'auteur du ticket est bien la personne** du prénom demandé (son compte Jira prouve son identité).
2. **Le groupe correspond à son équipe** : `dev` pour Back / Front / IA, `devops` pour Cloud / DevOps et l'admin de secours. Le script affiche
   le groupe inscrit dans la demande : si ce n'est pas le bon, répondre `N` et demander une nouvelle demande dans le ticket.
3. **Le contexte est le bon cluster** : le script refuse `k3d-…` et affiche le cluster actif.

Télécharger `lea.csr` depuis le ticket, puis :
```bash
./devops/scripts/creer-acces-nominatif.sh signer ~/Downloads/lea.csr
```
✅ Affiche le prénom et le groupe, demande `o/N`, puis `[OK] Kubeconfig créé : …/lea.kubeconfig (valable 90 jours)`.
Joindre `lea.kubeconfig` au ticket (sans clé, donc sans secret). Le ticket reste ouvert.

**4. Toi : installer et confirmer.** Télécharge `lea.kubeconfig` depuis le ticket, puis :
```bash
./devops/scripts/creer-acces-nominatif.sh installer ~/Downloads/lea.kubeconfig
```
✅ `[OK] Accès installé : ~/.kube/collectionr/lea.kubeconfig`

Teste-le avec `kubectl auth whoami` (voir ci-dessous), puis écris dans le ticket : « Badge installé, whoami OK ».
Ton badge est rangé à part : `~/.kube/config` (tes contextes `collectionr`, `k3d-…`) n'est **jamais** modifié.

**5. DevOps : clôturer** le ticket une fois la confirmation reçue.
Les tickets `[BADGE]` clôturés forment **le registre des accès donnés**.

### Utiliser et vérifier son badge

Le badge ne sert que si tu l'appelles avec `KUBECONFIG=…` devant la commande :
```bash
KUBECONFIG=~/.kube/collectionr/lea.kubeconfig kubectl auth whoami
```
✅ `Username: lea` · `Groups: [collectionr:dev system:authenticated]`

Vérifier ses droits (groupe `dev`) :
```bash
KUBECONFIG=~/.kube/collectionr/lea.kubeconfig kubectl auth can-i get pods --subresource=log
KUBECONFIG=~/.kube/collectionr/lea.kubeconfig kubectl auth can-i get secrets
```
✅ `yes` puis `no`.

> ⚠️ Pour les logs, tunnels et `exec`, utilise `--subresource=…` : `kubectl auth can-i create pods/portforward` teste en
> réalité « créer un Pod **nommé** portforward », et répond donc `no` à tort.

### Durée de vie et départ d'un membre

- Le badge est **valable 90 jours**. Pour le renouveler : supprimer `~/.kube/collectionr/lea.*`, puis ouvrir un nouveau ticket `[BADGE]`.
- Kubernetes **ne sait pas révoquer** un badge : à son départ, celui d'un membre **expire tout seul** au bout de 90 jours au plus.
- **Admin de secours** : le chef de projet a aussi un badge `devops`, à n'utiliser que si l'équipe DevOps n'est pas
  disponible (incident, absence, fin de projet). Il peut ainsi signer les nouveaux badges et renouveler le sien : l'accès
  au cluster ne dépend jamais des seuls membres de l'équipe DevOps.

### Erreurs fréquentes

| Message | Cause | Solution |
|---|---|---|
| `The connection to the server localhost:8080 was refused` | Le fichier indiqué dans `KUBECONFIG=…` n'existe pas (étape 3 oubliée, ou chemin faux) | Lancer `installer`, puis vérifier le chemin : `ls ~/.kube/collectionr/` |
| `error: You must be logged in to the server (Unauthorized)` | Badge expiré (plus de 90 jours) | Renouveler (voir ci-dessus) |
| `Error from server (Forbidden): … User "lea" cannot …` | Action non autorisée pour ton groupe : **normal** pour les Secrets en `dev` | Si l'accès est nécessaire, en parler au DevOps |
| `La clé … existe déjà` | Une demande a déjà été faite sur ce poste | Utiliser l'accès existant, ou supprimer `~/.kube/collectionr/lea.*` pour tout refaire |
| `Le cluster actif est 'k3d-…'` (au `signer`) | Contexte KubeQuest actif | Basculer sur le cluster CollectionR, puis relancer |

---

## CI / CD

Les pipelines GitHub Actions sont définis dans `.github/workflows/` et se déclenchent sur les **Pull Requests** vers `dev` et `main` (`opened`, `synchronize`, `reopened`, `ready_for_review`).

| Workflow | Nom | Déclencheur (`paths`) | Jobs |
|---|---|---|---|
| `backend-ci.yaml` | Backend CI NestJs | `backend/**` | `gitleaks`, `backend`, `notify-failure` |
| `frontend-ci.yaml` | Frontend CI React | `frontend/**` | `gitleaks`, `frontend`, `notify-failure` |
| `worker-ocr-ci.yaml` | Worker OCR CI Python | `microservices/worker-ocr/**` | `gitleaks`, `worker-ocr`, `notify-failure` |
| `worker-tcg-ci.yaml` | Worker TCG CI Python | `microservices/tcg/**` | `gitleaks`, `worker-tcg`, `notify-failure` |
| `security-ci.yaml` | Security CI - Gitleaks | Tous les fichiers | `gitleaks`, `notify-failure` |
| `infra-ci.yaml` | Infra CI - K3s (k3d) | `devops/**` (sauf les `.md`) | `gitleaks`, `k3d-infra-test`, `notify-failure` |
| `docker-multiarch-check.yaml` | Docker Multiarch Check | `microservices/tcg/**` (sauf `tests/`) | `tcg` (appelle `_docker-multiarch.yaml` : build amd64 + arm64, sans publication) |

Fonctionnement commun :
- **Fail-fast sécurité (`gitleaks`)** : scan de secrets exécuté en premier avant les jobs applicatifs.
- **Alerting (`notify-failure`)** : notification automatique en cas d'échec d'un pipeline.
- **Formatage YAML** : indentation de **2 espaces**, sans tabulations ni espaces en fin de ligne, avec un saut de ligne final.

### Gitleaks et Fail-Fast

Afin de garantir qu'aucun secret ne puisse être mergé dans le dépôt (GitHub public temporaire pour l'Alpha), la sécurité repose sur deux niveaux :
1. **Workflow global `security-ci.yaml`** : exécuté sur **toutes les Pull Requests** sans restriction de chemin (couvre `devops/`, `docs/` et la racine).
2. **Workflows applicatifs** (`backend-ci.yaml`, `frontend-ci.yaml`, `worker-ocr-ci.yaml`, `worker-tcg-ci.yaml`) : exécutent Gitleaks en premier job
(`fetch-depth: 0`) et déclarent une dépendance `needs: [gitleaks]` sur les jobs suivants.

### Principe Fail-Fast

Tous les jobs de lint, build et tests déclarent formellement une dépendance :
```yaml
needs: [gitleaks]
```
En cas de détection d'un secret dans les commits de la Pull Request :
1. Le job `gitleaks` échoue immédiatement (`exit code: 1`).
2. GitHub Actions annule/ignore (`SKIPPED`) les jobs applicatifs dépendants.
3. Aucune ressource de calcul n'est gaspillée (pas de lint, pas de build, pas de tests).

---

## Debug : suivre les logs avec Stern

Stern affiche en direct les logs de **plusieurs Pods à la fois**, et **suit automatiquement les Pods recréés**
(redémarrage, nouvelle image), ce que `kubectl logs` ne fait pas. C'est l'outil léger retenu pour le poste local :
pas de Prometheus/Grafana/Loki en développement (`docs/devops/D04-observabilité-slo.md`).

### Installer

**Linux / Windows (WSL2)** : version écrite en toutes lettres (une variable vide donnerait un `404` au téléchargement) :
```bash
cd /tmp
curl -fsSLO https://github.com/stern/stern/releases/download/v1.35.0/stern_1.35.0_linux_amd64.tar.gz
curl -fsSLO https://github.com/stern/stern/releases/download/v1.35.0/checksums.txt
grep stern_1.35.0_linux_amd64.tar.gz checksums.txt | sha256sum -c -
tar -xzf stern_1.35.0_linux_amd64.tar.gz stern
sudo install -m 755 stern /usr/local/bin/stern
rm stern stern_1.35.0_linux_amd64.tar.gz checksums.txt
cd ~/collectionr
stern --version
```
✅ `stern_1.35.0_linux_amd64.tar.gz: OK` (empreinte vérifiée), puis `version: 1.35.0`.
Processeur ARM (`uname -m` affiche `aarch64`) : remplace `amd64` par `arm64` dans les 3 noms de fichier.

**macOS** : `brew install stern`.

### Commandes types

> ⚠️ **Stern occupe son terminal** jusqu'à `Ctrl+C` : tape tes autres commandes (`curl`, `kubectl`…) dans un **2e terminal**.
> Vérifie d'abord le cluster : `kubectl config current-context` → Linux / Windows (WSL2) : `collectionr` · macOS : `rancher-desktop`.

| Je veux… | Commande |
|---|---|
| Suivre le Backend en direct | `stern --namespace development backend` |
| Suivre tous les Pods du projet | `stern --namespace development --selector app.kubernetes.io/part-of=collectionr` |
| Revoir les 10 dernières minutes, sans suivre | `stern --namespace development backend --since 10m --no-follow` |
| Cibler un composant par son label | `stern --namespace development --selector app.kubernetes.io/name=postgresql` |

`backend` est une **recherche dans le nom des Pods** : inutile de taper le nom complet (`backend-xxxxx`), et la complétion Tab n'est pas fiable ici.

Démonstration : dans le terminal 1, `stern --namespace development backend` ; dans le terminal 2,
`kubectl rollout restart deployment/backend --namespace development`. Le terminal 1 affiche `+ backend-<nouveau-nom>`, puis les logs de démarrage du nouveau Pod.

### Lire la sortie

| Ligne | Signification |
|---|---|
| `+ postgresql-0 › postgresql` | Stern **commence** à suivre ce Pod (puis son conteneur) |
| `postgresql-0 postgresql <message>` | Une ligne de log : Pod, conteneur, puis message (une couleur par Pod) |
| `- postgresql-0 › postgresql` | Stern **arrête** de suivre ce Pod (Pod supprimé, ou fin d'un `--no-follow`) |

Les lignes de plusieurs Pods s'entremêlent : c'est normal, Stern les lit en parallèle. Chaque logiciel garde **son propre format** :
Redis (`… * Ready to accept connections`), PostgreSQL (`… UTC [1] LOG: …`), nginx pour le Frontend (`… [notice] …`) ;
seul le Backend écrit en **JSON** (`{"level":"info","service":"backend",…}`).

> **Pour tester, utilise une route `/api/v1/...`** (ex. `curl -s -H "Host: api.collectionr.localhost" http://localhost/api/v1/nope`) :
> chaque requête y produit une ligne JSON. `/health` n'est **volontairement pas journalisé** (il est hors de `/api/v1`) :
> les sondes de K3s l'appellent toutes les quelques secondes et noieraient les logs.

---

## Convention de labels Kubernetes

Toutes les ressources Kubernetes du projet appliquent la convention standard
`app.kubernetes.io/*`, dès le premier manifest (namespace `development`) :

| Label | Valeur | Usage |
|---|---|---|
| `app.kubernetes.io/name` | Nom du composant : `backend`, `postgresql`, `redis-ocr`… (`collectionr` pour le namespace) | Identifie un composant précis (Stern, NetworkPolicies) |
| `app.kubernetes.io/part-of` | `collectionr` | Regroupement logique |
| `app.kubernetes.io/managed-by` | `kubectl` | Outil de déploiement utilisé |
| `app.kubernetes.io/component` | *(variable selon la ressource)* | Type de ressource — ex: `database` pour PostgreSQL, `backend` pour l'API. Non appliqué au namespace lui-même. |

Cette convention permet aux NetworkPolicies, ServiceAccounts et Stern de sélectionner
les bons Pods sans ambiguïté.

Exemple :
```yaml
metadata:
  labels:
    app.kubernetes.io/name: backend
    app.kubernetes.io/part-of: collectionr
    app.kubernetes.io/component: api
    app.kubernetes.io/managed-by: kubectl
```
