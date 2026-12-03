#!/usr/bin/env bash
# setup-wsl2.sh
# CollectionR - Installation d'un cluster K3s local sous WSL2 (Windows)
# A executer DANS le terminal Ubuntu (WSL2), pas dans PowerShell.
#
# Ce script peut etre relance plusieurs fois sans probleme :
# il verifie a chaque etape ce qui est deja fait et ne le refait pas.

set -euo pipefail

echo "========================================="
echo "  CollectionR - Installation K3s / WSL2"
echo "========================================="
echo ""

echo "=== 0. Verification des outils requis ==="
for cmd in curl sudo grep; do
    if ! command -v "$cmd" &> /dev/null; then
        echo "ERREUR : '$cmd' est introuvable sur ce poste."
        echo "Installe-le avant de relancer ce script."
        exit 1
    fi
done
echo "OK - outils requis presents (curl, sudo, grep)."

echo ""
echo "=== 1. Verification de systemd ==="
if ! grep -q "systemd=true" /etc/wsl.conf 2>/dev/null; then
    echo "systemd non active. Ecriture de /etc/wsl.conf..."
    sudo bash -c 'cat >> /etc/wsl.conf << EOF

[boot]
systemd=true
EOF'
    echo ""
    echo "IMPORTANT : systemd vient d'etre active."
    echo "    1. Ferme ce terminal."
    echo "    2. Dans PowerShell (Windows), tape : wsl --shutdown"
    echo "    3. Relance Ubuntu, puis relance ce script."
    exit 0
else
    echo "OK - systemd deja active."
fi

echo ""
echo "=== 2. Mise a jour du systeme ==="
sudo apt update
echo "OK - liste des paquets mise a jour."
echo "NOTE : la mise a jour complete (upgrade) n'est pas forcee par ce script."
echo "       Lance 'sudo apt upgrade -y' toi-meme si tu le souhaites."

echo ""
echo "=== 3. Installation de K3s ==="
K3S_DEJA_ACTIF=false
if sudo systemctl is-active --quiet k3s 2>/dev/null; then
    K3S_DEJA_ACTIF=true
fi

if ! command -v k3s &> /dev/null; then
    echo "Installation de K3s..."
    curl -sfL https://get.k3s.io | sh -
    echo "OK - K3s installe."
else
    echo "OK - K3s deja installe."
fi

echo ""
echo "=== 4. Verification de kubectl ==="
if ! command -v kubectl &> /dev/null; then
    echo "ERREUR : kubectl est introuvable apres installation de K3s."
    exit 1
fi
echo "OK - kubectl disponible."

echo ""
echo "=== 5. Verification du service K3s ==="
if sudo systemctl is-active --quiet k3s; then
    echo "OK - K3s est demarre."
else
    echo "ERREUR : K3s n'est pas demarre."
    sudo systemctl status k3s --no-pager
    exit 1
fi

echo ""
echo "=== 6. Verification des ports 80 et 443 ==="
if [ "$K3S_DEJA_ACTIF" = true ]; then
    echo "K3s etait deja actif avant ce script : verification des ports ignoree"
    echo "(Traefik les occupe normalement, c'est attendu)."
else
    echo "Traefik (inclus dans K3s) a besoin de ces ports libres."
    if sudo ss -tlnp 2>/dev/null | grep -qE ':80[[:space:]]'; then
        echo "ATTENTION : le port 80 est deja utilise dans WSL2."
        sudo ss -tlnp | grep ':80'
    fi
    if sudo ss -tlnp 2>/dev/null | grep -qE ':443[[:space:]]'; then
        echo "ATTENTION : le port 443 est deja utilise dans WSL2."
        sudo ss -tlnp | grep ':443'
    fi

    if command -v powershell.exe &> /dev/null; then
        echo ""
        echo "Verification des ports cote Windows..."
        WIN_PORT_80=$(powershell.exe -Command "Get-NetTCPConnection -LocalPort 80 -ErrorAction SilentlyContinue" 2>/dev/null || true)
        WIN_PORT_443=$(powershell.exe -Command "Get-NetTCPConnection -LocalPort 443 -ErrorAction SilentlyContinue" 2>/dev/null || true)
        if [ -n "$WIN_PORT_80" ]; then
            echo "ATTENTION : le port 80 est deja utilise cote Windows."
            echo "Traefik risque d'etre inaccessible depuis le navigateur Windows (IIS, Skype, Docker Desktop...)."
        fi
        if [ -n "$WIN_PORT_443" ]; then
            echo "ATTENTION : le port 443 est deja utilise cote Windows."
        fi
    else
        echo "(powershell.exe non trouve, verification cote Windows ignoree)"
    fi
    echo "Verification des ports terminee (les alertes n'arretent pas le script)."
fi

echo ""
echo "=== 7. Configuration du kubeconfig ==="
mkdir -p "$HOME/.kube"

# Copie lisible du kubeconfig de K3s (le fichier d'origine appartient a root).
# mktemp cree le fichier avec les droits 600 : il n'est lisible que par toi.
# Si le script s'arrete en cours de route, les copies temporaires (qui contiennent des cles) sont effacees.
K3S_KUBECONFIG="" EXISTING_KUBECONFIG="" MERGED_KUBECONFIG=""
trap 'rm -f "$K3S_KUBECONFIG" "$EXISTING_KUBECONFIG" "$MERGED_KUBECONFIG"' EXIT
K3S_KUBECONFIG="$(mktemp)"
sudo cat /etc/rancher/k3s/k3s.yaml > "$K3S_KUBECONFIG"

# K3s nomme tout "default" (cluster, utilisateur, contexte) : on renomme en "collectionr" dans la copie,
# pour ne jamais entrer en conflit avec un autre cluster et savoir tout de suite ou l'on travaille.
sed -i \
    -e 's/^\([[:space:]]*-\{0,1\}[[:space:]]*name:[[:space:]]*\)default$/\1collectionr/' \
    -e 's/^\([[:space:]]*cluster:[[:space:]]*\)default$/\1collectionr/' \
    -e 's/^\([[:space:]]*user:[[:space:]]*\)default$/\1collectionr/' \
    -e 's/^current-context:[[:space:]]*default$/current-context: collectionr/' \
    "$K3S_KUBECONFIG"
K3S_SERVER="$(kubectl config view --kubeconfig "$K3S_KUBECONFIG" -o jsonpath='{.clusters[?(@.name=="collectionr")].cluster.server}')"
if [ -z "$K3S_SERVER" ]; then
    rm -f "$K3S_KUBECONFIG"
    echo "ERREUR : le renommage du kubeconfig de K3s en \"collectionr\" a echoue. Ton fichier n'a pas ete modifie."
    exit 1
fi

if [ -f "$HOME/.kube/config" ]; then
    BACKUP_FILE="$HOME/.kube/config.backup.$(date +%Y%m%d%H%M%S)"
    echo "Un fichier kubeconfig existe deja. Sauvegarde en cours..."
    cp "$HOME/.kube/config" "$BACKUP_FILE"
    echo "OK - backup cree : $BACKUP_FILE"

    # Tout se prepare sur une copie : ton fichier n'est remplace qu'a la fin, une fois la fusion reussie.
    EXISTING_KUBECONFIG="$(mktemp)"
    cp "$HOME/.kube/config" "$EXISTING_KUBECONFIG"

    # Ancienne installation : un "default" qui pointe vers CE K3s est l'ancien nom de "collectionr", on le retire.
    # Un "default" qui pointe ailleurs est un autre cluster : on n'y touche pas.
    # "|| true" : un fichier sans aucun cluster (ex. dernier cluster k3d supprime) fait echouer la recherche : pas d'ancien "default".
    OLD_SERVER="$(kubectl config view --kubeconfig "$EXISTING_KUBECONFIG" -o jsonpath='{.clusters[?(@.name=="default")].cluster.server}' 2>/dev/null || true)"
    if [ "$OLD_SERVER" = "$K3S_SERVER" ]; then
        kubectl config delete-context default --kubeconfig "$EXISTING_KUBECONFIG" > /dev/null 2>&1 || true
        kubectl config delete-cluster default --kubeconfig "$EXISTING_KUBECONFIG" > /dev/null 2>&1 || true
        kubectl config delete-user default --kubeconfig "$EXISTING_KUBECONFIG" > /dev/null 2>&1 || true
        echo "OK - ancien contexte \"default\" de K3s remplace par \"collectionr\"."
    fi

    # Fusion : K3s est AJOUTE a tes contextes existants (k3d, Docker Desktop...), au lieu de les ecraser.
    # K3s est lu en premier : une ancienne entree "collectionr" est remplacee par celle-ci, a jour.
    # "| cat >" et non "> " : un kubectl installe par Snap n'a pas le droit d'ecrire lui-meme dans un fichier
    # de /tmp (erreur "bad file descriptor"). S'il echoue, pipefail arrete le script avant le mv.
    MERGED_KUBECONFIG="$(mktemp)"
    KUBECONFIG="$K3S_KUBECONFIG:$EXISTING_KUBECONFIG" kubectl config view --flatten | cat > "$MERGED_KUBECONFIG"
    mv "$MERGED_KUBECONFIG" "$HOME/.kube/config"
    rm -f "$K3S_KUBECONFIG" "$EXISTING_KUBECONFIG"
    echo "OK - contexte K3s ajoute a tes contextes existants."
else
    mv "$K3S_KUBECONFIG" "$HOME/.kube/config"
fi

chmod 600 "$HOME/.kube/config"
kubectl config use-context collectionr --kubeconfig "$HOME/.kube/config" > /dev/null
echo "OK - kubeconfig configure et securise (droits 600), contexte actif : collectionr."
echo "Contextes disponibles :"
kubectl config get-contexts --kubeconfig "$HOME/.kube/config" -o name

echo ""
echo "=== 8. Validation finale du cluster ==="
echo "Attente de la disponibilite du noeud..."
kubectl wait --for=condition=Ready node --all --timeout=60s

echo "Attente de la disponibilite des pods systeme (hors jobs deja termines)..."
kubectl wait --for=condition=Ready pods --all -n kube-system --timeout=120s --field-selector=status.phase!=Succeeded

echo ""
echo "Etat des pods systeme (Traefik, CoreDNS, Local-path-provisioner) :"
kubectl get pods -n kube-system

echo ""
echo "========================================="
echo "  Installation K3s terminee !"
echo "========================================="
echo ""
