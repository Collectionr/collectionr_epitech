# Convention des demandes au DevOps — CollectionR

**Pourquoi** : toutes les demandes adressées à l'équipe DevOps (accès, aide, configuration, secret) passent par **une seule
porte d'entrée**, un ticket Jira. Rien ne se perd dans les messages Discord, chacun voit où en est sa demande, et on garde
la trace de qui a demandé quoi et de qui l'a accordé (C01 §4.1 : accès « totalement traçables »).

---

## 1. Créer une demande

Un ticket Jira dans le projet **COLLR** :

| Champ | Valeur |
|---|---|
| Type | Tâche |
| Titre | `[TYPE] description courte` (types au §2) |
| Parent | Epic **[DevOps] Demandes** |
| Étiquette | Le type, en minuscules : `badge`, `aide`, `config` ou `secret` |
| Responsable | Lead DevOps |
| Version, story points | Aucun : ces demandes ne font partie d'aucun jalon |

**Bloquant ?** Crée le ticket, puis envoie son lien au DevOps sur Discord. Discord sert à **prévenir**, Jira à **tracer**.

---

## 2. Les 4 types

| Type | Quand | Exemple de titre | À mettre dans la description |
|---|---|---|---|
| `[BADGE]` | Obtenir ou renouveler ton accès nominatif à un cluster partagé (Staging) | `[BADGE] Accès Staging — lea` | Ton équipe (Back, Front, IA ou DevOps), puis ta demande `lea.csr` en pièce jointe. Étapes : [devops/README.md](../../devops/README.md#accès-nominatifs-cluster-partagé) |
| `[AIDE]` | Tu es bloqué sur l'environnement : installation, `deploy.sh`, `dev.sh`, cluster, CI | `[AIDE] deploy.sh échoue sur mon poste (macOS)` | Ton OS, la commande lancée, le message d'erreur **complet** (copié, pas en capture), ce que tu as déjà essayé ([ONBOARDING.md](../../devops/ONBOARDING.md), §8 Erreurs fréquentes) |
| `[CONFIG]` | Ajouter ou changer un réglage du cluster : variable d'environnement, ressource, Ingress, nouveau service | `[CONFIG] Ajouter la variable SCAN_MAX_SIZE au Backend` | Le service, le réglage, la valeur voulue (non secrète) et pourquoi. Le lien de la PR concernée, s'il y en a une |
| `[SECRET]` | Un service a besoin d'un nouveau secret (mot de passe, clé d'API, jeton) | `[SECRET] Clé API PokeTrace pour le Worker TCG` | Le service, le fournisseur, l'environnement, et le nom de la variable attendue. **Jamais la valeur** (§3) |

---

## 3. ⚠️ Jamais de secret dans Jira

Jira est lu par toute l'équipe et **garde l'historique**, même après suppression d'un commentaire. Donc, ni dans le titre,
ni dans la description, ni dans un commentaire, ni en pièce jointe : **aucun mot de passe, clé d'API, jeton, fichier `.env`
ni clé privée** (`.key`).

- **Pour un `[SECRET]`** : le ticket décrit le **besoin**. La valeur est transmise **directement au DevOps**, qui la saisit
  lui-même dans le Secret Kubernetes ([devops/README.md](../../devops/README.md#secrets-à-créer-avant-de-déployer)).
- **Pour un `[BADGE]`** : seuls `lea.csr` et `lea.kubeconfig` passent par le ticket. Ils ne contiennent aucun secret.
  `lea.key` ne quitte jamais ton poste.
- **Un secret a été collé par erreur ?** Préviens le DevOps tout de suite. Le secret est considéré comme **compromis** :
  supprimer le commentaire ne suffit pas, il faut **le changer** chez le fournisseur et dans le cluster.

---

## 4. Déroulement

| Étape | Qui | Statut Jira |
|---|---|---|
| 1. Créer le ticket (§1) | Demandeur | À faire |
| 2. Prendre la demande, la traiter, écrire en commentaire ce qui a été fait | DevOps | En cours |
| 3. Vérifier que ça marche et le confirmer en commentaire (ex. « Badge installé, whoami OK ») | Demandeur | En cours |
| 4. Clôturer | DevOps | Terminé |

**Seul le DevOps clôture**, après la confirmation du demandeur. Si la demande est refusée (droits trop larges, demande en
double…), le DevOps explique pourquoi en commentaire avant de clôturer.

---

## 5. Retrouver les demandes

| Je veux… | Filtre Jira |
|---|---|
| Voir les demandes en attente (DevOps) | Epic **[DevOps] Demandes** et statut différent de « Terminé » |
| Voir le registre des accès donnés | Étiquette `badge` et statut « Terminé » |
| Suivre mes propres demandes | Epic **[DevOps] Demandes** et rapporteur = moi |
