#!/usr/bin/env bash
# Creates .env with fresh secrets, builds the images and starts everything. Safe to run again,
# for example after changing .env or updating the code.
set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "$1" >&2; exit 1; }
command -v docker >/dev/null || fail "Install Docker first: https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || fail "Docker is not running. Start it and try again."

if [ ! -f .env ]; then
  key="${ANTHROPIC_API_KEY:-}"
  if [ -z "$key" ] && [ -t 0 ]; then
    echo "With a Claude API key (from platform.claude.com) you can type requests on Appyard's own page."
    echo "Using Appyard from Claude Desktop needs no key."
    read -rsp "API key, not shown while you type, or Enter to skip: " key
    echo
  fi
  secret() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
  (
    umask 077
    cat env.example
    echo
    echo "ANTHROPIC_API_KEY=$key"
    echo "STUDIO_PASSWORD=$(secret 8)"
    echo "INTERNAL_TOKEN=$(secret 32)"
    echo "GIT_SECRET=$(secret 32)"
  ) > .env
  chmod 600 .env
fi

agent=false; replicas=0
if grep -q '^ANTHROPIC_API_KEY=.' .env; then agent=true; replicas=1; fi

kubectl() { docker exec -i appyard-k3s kubectl "$@"; }
# Prints the lines of .env for the given names, so each part gets only the secrets it needs.
settings() { for name in "$@"; do { cat .env; echo "AGENT_ENABLED=$agent"; } | grep -E "^$name=." || true; done; }
from_env() { # kind name setting...
  local kind=$1 name=$2; shift 2
  local args=()
  while IFS= read -r line; do [ -z "$line" ] || args+=("--from-literal=$line"); done < <(settings "$@")
  kubectl -n appyard create $kind "$name" ${args[@]+"${args[@]}"} --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}

echo "1/4 Building the images (a few minutes the first time)"
base=(${BUILD_BASE:+--build-arg "BASE=$BUILD_BASE"})
docker build -q -t appyard-server:local ${base[@]+"${base[@]}"} ./server >/dev/null
images=(appyard-server:local)
if $agent; then
  docker build -q -t appyard-agent:local ${base[@]+"${base[@]}"} ./agent >/dev/null
  images+=(appyard-agent:local)
fi
docker build -q -t appyard-app-base:local ./app >/dev/null

echo "2/4 Starting Kubernetes"
docker compose up -d
for _ in $(seq 60); do kubectl get nodes 2>/dev/null | grep -q ' Ready' && break; sleep 2; done
kubectl get nodes 2>/dev/null | grep -q ' Ready' || fail "Kubernetes did not start. See: docker logs appyard-k3s"
docker exec appyard-k3s chmod 755 /var/lib/rancher/k3s/storage
docker save "${images[@]}" | docker exec -i appyard-k3s ctr -n k8s.io images import - >/dev/null

echo "3/4 Starting Appyard"
sed -n '1,/^---$/p' k8s/appyard.yaml | kubectl apply -f - >/dev/null
from_env configmap settings AGENT_ENABLED MODEL MODEL_BASE_URL APP_MEMORY BUILD_MEMORY BUILD_MINUTES MAX_BUILDS ALLOWED_HOSTS APPS_DOMAIN APP_URL SECURE_COOKIES
from_env "secret generic" model ANTHROPIC_API_KEY
from_env "secret generic" studio STUDIO_PASSWORD
from_env "secret generic" internal INTERNAL_TOKEN GIT_SECRET
kubectl apply -f - < k8s/appyard.yaml >/dev/null
kubectl -n appyard scale deployment modelproxy --replicas=$replicas >/dev/null
kubectl -n appyard rollout restart deployment studio git modelproxy egress gateway >/dev/null
for name in registry git modelproxy egress gateway studio; do
  kubectl -n appyard rollout status deployment "$name" --timeout=180s >/dev/null || fail "$name did not start. See: docker exec appyard-k3s kubectl -n appyard describe pods -l app=$name"
done

echo "4/4 Loading the base image for apps"
docker save appyard-app-base:local | kubectl -n appyard exec -i deploy/studio -- \
  sh -c 'cat > /tmp/base.tar && crane push --insecure /tmp/base.tar registry:5000/base:latest >/dev/null && rm /tmp/base.tar'

echo
echo "Open http://localhost:8080"
echo "Password: $(sed -n 's/^STUDIO_PASSWORD=//p' .env)"
