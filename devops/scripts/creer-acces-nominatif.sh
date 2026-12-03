#!/usr/bin/env bash
# =============================================================================
# creer-acces-nominatif.sh — Accès nominatif d'un membre à un cluster partagé
#
# Donne à un membre son propre kubeconfig, à son nom. Ses droits dépendent de
# son groupe (voir devops/k3s/rbac-equipe.yaml) :
#   dev     -> lecture seule dans "development", logs, tunnels, PAS les Secrets
#   devops  -> droits complets
#
# Inutile pour son propre K3s local (il y est déjà admin) : sert pour un
# cluster partagé (Staging). Testable en local en jouant les deux rôles.
#
# La clé privée du membre ne quitte JAMAIS son poste. Trois étapes :
#   1. MEMBRE : ./devops/scripts/creer-acces-nominatif.sh demande lea dev
#              -> envoie lea.csr au DevOps (fichier public, pas secret)
#   2. DEVOPS : ./devops/scripts/creer-acces-nominatif.sh signer lea.csr
#              -> renvoie lea.kubeconfig au membre (sans clé, pas secret)
#   3. MEMBRE : ./devops/scripts/creer-acces-nominatif.sh installer lea.kubeconfig
#
# Prérequis : devops/k3s/rbac-equipe.yaml appliqué sur le cluster.
# Compatible Linux, WSL2 et macOS (bash 3.2+).
# =============================================================================

set -euo pipefail

# Dossier personnel des accès nominatifs (clé, demande, kubeconfig).
# Séparé de ~/.kube/config pour ne jamais écraser tes autres contextes (k3d…).
DOSSIER="${HOME}/.kube/collectionr"

PREFIXE_GROUPE="collectionr:"
GROUPES_AUTORISES="dev devops"

# Durée de validité du certificat : 90 jours (à refaire ensuite avec "demande").
DUREE_SECONDES=7776000
TAILLE_CLE_RSA=2048
ATTENTE_SIGNATURE_SECONDES=30

NAMESPACE_PAR_DEFAUT="development"
NOM_CLUSTER="collectionr"

# --- Couleurs (désactivées si la sortie n'est pas un terminal) ---------------
if [ -t 1 ]; then
  VERT="\033[32m"; ROUGE="\033[31m"; JAUNE="\033[33m"; RESET="\033[0m"
else
  VERT=""; ROUGE=""; JAUNE=""; RESET=""
fi

ok()     { printf "${VERT}[OK]${RESET} %s\n" "$1"; }
erreur() { printf "${ROUGE}[ERREUR]${RESET} %s\n" "$1" >&2; exit 1; }
info()   { printf "${JAUNE}[INFO]${RESET} %s\n" "$1"; }

afficher_aide() {
  cat <<'EOF'
creer-acces-nominatif.sh — kubeconfig personnel d'un membre (cluster partagé).

Usage :
  1. MEMBRE : ./devops/scripts/creer-acces-nominatif.sh demande PRENOM GROUPE
             GROUPE = dev ou devops. Crée la clé (reste sur le poste) et
             PRENOM.csr, à envoyer au DevOps.
  2. DEVOPS : ./devops/scripts/creer-acces-nominatif.sh signer PRENOM.csr
             Fait signer la demande par le cluster et crée PRENOM.kubeconfig,
             à renvoyer au membre.
  3. MEMBRE : ./devops/scripts/creer-acces-nominatif.sh installer PRENOM.kubeconfig
             Ajoute la clé : l'accès est prêt.

  ./devops/scripts/creer-acces-nominatif.sh --help   affiche cette aide

PRENOM : lettres minuscules, chiffres et tirets (ex. lea, jean-marc).
Fichiers du membre : ~/.kube/collectionr/
EOF
}

# --- Vérifications communes ----------------------------------------------------
verifier_commande() {
  command -v "$1" >/dev/null 2>&1 || erreur "Commande introuvable : $1"
}

verifier_prenom() {
  case "$1" in
    ""|-*|*-|*[!a-z0-9-]*) erreur "Prénom invalide : '$1' (minuscules, chiffres, tirets)" ;;
  esac
}

verifier_groupe() {
  for g in $GROUPES_AUTORISES; do
    [ "$1" = "$g" ] && return 0
  done
  erreur "Groupe invalide : '$1' (attendu : $GROUPES_AUTORISES)"
}

# Même garde-fou que deploy.sh : jamais sur un cluster k3d (KubeQuest).
verifier_contexte() {
  local contexte
  contexte="$(kubectl config current-context 2>/dev/null || true)"
  case "$contexte" in
    "") erreur "Aucun contexte kubectl actif. K3s est-il allumé ?" ;;
    k3d-*) erreur "Le cluster actif est '$contexte' (k3d), pas CollectionR.
  Bascule : k3d cluster stop kube-test && sudo systemctl start k3s && kubectl config use-context collectionr" ;;
  esac
  info "Cluster actif : $contexte"
}

# --- 1. demande (membre) ---------------------------------------------------------
demande() {
  local prenom="$1" groupe="$2"
  verifier_prenom "$prenom"
  verifier_groupe "$groupe"
  verifier_commande openssl

  local cle="$DOSSIER/$prenom.key" csr="$DOSSIER/$prenom.csr"
  [ -e "$cle" ] && erreur "La clé $cle existe déjà. Supprime-la seulement si tu veux tout refaire."

  mkdir -p "$DOSSIER"
  chmod 700 "$DOSSIER"
  # umask 077 : la clé est créée lisible par toi seul.
  ( umask 077
    openssl req -new -newkey "rsa:$TAILLE_CLE_RSA" -nodes \
      -keyout "$cle" -out "$csr" \
      -subj "/CN=$prenom/O=$PREFIXE_GROUPE$groupe" 2>/dev/null
  ) || erreur "openssl n'a pas pu créer la demande."

  ok "Clé privée créée : $cle (ne la partage jamais)"
  ok "Demande créée    : $csr"
  info "Envoie $prenom.csr au DevOps. Ce fichier n'est pas secret."
}

# --- 2. signer (DevOps) ---------------------------------------------------------
signer() {
  local fichier_csr="$1"
  [ -f "$fichier_csr" ] || erreur "Fichier introuvable : $fichier_csr"
  verifier_commande openssl
  verifier_commande kubectl
  verifier_contexte

  # Lire le nom (CN) et le groupe (O) inscrits dans la demande.
  local sujet prenom groupe_complet groupe
  sujet="$(openssl req -in "$fichier_csr" -noout -subject -nameopt multiline)" \
    || erreur "$fichier_csr n'est pas une demande de certificat valide."
  prenom="$(printf '%s\n' "$sujet" | sed -n 's/^ *commonName *= *//p')"
  groupe_complet="$(printf '%s\n' "$sujet" | sed -n 's/^ *organizationName *= *//p')"
  verifier_prenom "$prenom"
  case "$groupe_complet" in
    "$PREFIXE_GROUPE"*) groupe="${groupe_complet#"$PREFIXE_GROUPE"}" ;;
    *) erreur "Groupe inattendu dans la demande : '$groupe_complet'" ;;
  esac
  verifier_groupe "$groupe"

  echo
  info "Demande de : $prenom   groupe : $groupe_complet"
  printf "Confirmer la signature ? [o/N] "
  local reponse
  read -r reponse
  [ "$reponse" = "o" ] || erreur "Annulé."

  # Demande de signature envoyée au cluster (un objet par membre).
  local nom_objet="collectionr-$prenom" requete
  requete="$(base64 < "$fichier_csr" | tr -d '\n')"
  kubectl delete certificatesigningrequest "$nom_objet" --ignore-not-found >/dev/null
  kubectl apply -f - >/dev/null <<EOF
apiVersion: certificates.k8s.io/v1
kind: CertificateSigningRequest
metadata:
  name: $nom_objet
  labels:
    app.kubernetes.io/part-of: collectionr
    app.kubernetes.io/component: rbac
spec:
  request: $requete
  signerName: kubernetes.io/kube-apiserver-client
  expirationSeconds: $DUREE_SECONDES
  usages:
    - client auth
EOF
  kubectl certificate approve "$nom_objet" >/dev/null
  ok "Demande approuvée."

  # Attendre que le cluster ait signé.
  local certificat="" i=0
  while [ -z "$certificat" ] && [ "$i" -lt "$ATTENTE_SIGNATURE_SECONDES" ]; do
    certificat="$(kubectl get certificatesigningrequest "$nom_objet" -o jsonpath='{.status.certificate}')"
    [ -n "$certificat" ] || { sleep 1; i=$((i + 1)); }
  done
  [ -n "$certificat" ] || erreur "Le cluster n'a pas signé en ${ATTENTE_SIGNATURE_SECONDES}s."

  # Construire le kubeconfig : adresse du cluster + certificat, SANS la clé.
  local serveur autorite sortie
  serveur="$(kubectl config view --minify --raw -o jsonpath='{.clusters[0].cluster.server}')"
  autorite="$(kubectl config view --minify --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')"
  sortie="$(dirname "$fichier_csr")/$prenom.kubeconfig"
  cat > "$sortie" <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: $NOM_CLUSTER
    cluster:
      server: $serveur
      certificate-authority-data: $autorite
users:
  - name: $prenom
    user:
      client-certificate-data: $certificat
contexts:
  - name: $NOM_CLUSTER-$prenom
    context:
      cluster: $NOM_CLUSTER
      user: $prenom
      namespace: $NAMESPACE_PAR_DEFAUT
current-context: $NOM_CLUSTER-$prenom
EOF
  ok "Kubeconfig créé : $sortie (valable $((DUREE_SECONDES / 86400)) jours)"
  info "Adresse du cluster inscrite : $serveur"
  info "Renvoie $prenom.kubeconfig au membre. Il ne contient aucune clé."
}

# --- 3. installer (membre) ------------------------------------------------------
installer() {
  local fichier="$1"
  [ -f "$fichier" ] || erreur "Fichier introuvable : $fichier"
  verifier_commande kubectl

  local prenom
  prenom="$(kubectl config view --kubeconfig "$fichier" -o jsonpath='{.users[0].name}')"
  verifier_prenom "$prenom"
  local cle="$DOSSIER/$prenom.key" cible="$DOSSIER/$prenom.kubeconfig"
  [ -f "$cle" ] || erreur "Clé introuvable : $cle (as-tu lancé 'demande' sur ce poste ?)"

  # Copier seulement si le fichier n'est pas déjà rangé au bon endroit.
  [ "$fichier" -ef "$cible" ] || ( umask 077; cp "$fichier" "$cible" )
  kubectl config set-credentials "$prenom" --kubeconfig "$cible" \
    --client-key "$cle" --embed-certs >/dev/null
  chmod 600 "$cible"

  ok "Accès installé : $cible"
  info "Vérifier qui tu es pour le cluster :"
  echo "  KUBECONFIG=$cible kubectl auth whoami"
}

# --- Options ------------------------------------------------------------------
case "${1:-}" in
  demande)   [ $# -eq 3 ] || { afficher_aide; exit 1; }; demande "$2" "$3" ;;
  signer)    [ $# -eq 2 ] || { afficher_aide; exit 1; }; signer "$2" ;;
  installer) [ $# -eq 2 ] || { afficher_aide; exit 1; }; installer "$2" ;;
  -h|--help) afficher_aide ;;
  *) afficher_aide; exit 1 ;;
esac
