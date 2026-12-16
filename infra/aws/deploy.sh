#!/usr/bin/env bash
# =====================================================================
# med.bula · cria ou atualiza o stack "medbula" (CloudFormation).
#
# Onde rodar: AWS CloudShell em us-east-1 (ou qualquer AWS CLI v2 já
# autenticada na conta 724270902595), na pasta que tem medbula.yml.
#
#   bash deploy.sh plano      # só leitura: o que existe + parâmetros resolvidos
#   bash deploy.sh aplicar    # cria/atualiza de verdade
#
# Variáveis (exporte antes):
#   ADMIN_EMAIL     obrigatória   e-mail do root do Coolify e do super_admin
#   COOLIFY_MODE    local|remoto  (padrão local)
#   PAINEL          tunel|porta8000|nenhum (padrão tunel; só no modo local)
#   COOLIFY_IP      modo remoto: IP fixo do Coolify que vai gerenciar o servidor
#   COOLIFY_PUBKEY  modo remoto: chave PÚBLICA desse Coolify
#   INSTANCE_TYPE   padrão t4g.medium
#   DB_MIN_ACU      padrão 0.5 (0 = pausa sozinho)     DB_MAX_ACU  padrão 2
#
# Nenhuma senha passa por aqui: todas nascem no Secrets Manager.
# =====================================================================
set -euo pipefail
export AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""

CONTA=724270902595
VPC=vpc-09d5c88634600e36e
STACK=medbula
ACAO="${1:-plano}"
DIR="$(cd "$(dirname "$0")" && pwd)"

# Git Bash no Windows: o aws.exe não entende caminho /c/... (file:// quebra)
# e devolve as linhas com \r no fim (quebra as comparações). Corrige os dois.
if command -v cygpath >/dev/null 2>&1; then
  DIR="$(cygpath -m "$DIR")"
  aws() { command aws "$@" | tr -d '\r'; }
fi

COOLIFY_MODE="${COOLIFY_MODE:-local}"
PAINEL="${PAINEL:-tunel}"
INSTANCE_TYPE="${INSTANCE_TYPE:-t4g.medium}"
DB_MIN_ACU="${DB_MIN_ACU:-0.5}"
DB_MAX_ACU="${DB_MAX_ACU:-2}"

echo "== Identidade =="
ATUAL="$(aws sts get-caller-identity --query Account --output text)"
aws sts get-caller-identity --query Arn --output text
[ "$ATUAL" = "$CONTA" ] || { echo "Conta $ATUAL, esperada $CONTA. Parando."; exit 1; }

echo; echo "== O que já existe com Project=med-bula =="
aws resourcegroupstaggingapi get-resources --tag-filters Key=Project,Values=med-bula \
  --query 'ResourceTagMappingList[].ResourceARN' --output text | tr '\t' '\n' | sed 's/^/  /'
echo "  segredos med-bula/: $(aws secretsmanager list-secrets --filters Key=name,Values=med-bula/ --query 'SecretList[].Name' --output text)"
ST="$(aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>&1)" || true
case "$ST" in
  *"does not exist"*) ST="não existe" ;;
  *AccessDenied*|*"not authorized"*) ST="SEM PERMISSÃO para consultar (cloudformation:DescribeStacks)" ;;
esac
echo "  stack $STACK: $ST"

echo; echo "== Rede (VPC padrão $VPC) =="
mapfile -t SUBNETS < <(aws ec2 describe-subnets \
  --filters "Name=vpc-id,Values=$VPC" Name=default-for-az,Values=true \
  --query 'Subnets[].[SubnetId,AvailabilityZone]' --output text | sort -k2)
[ "${#SUBNETS[@]}" -ge 2 ] || { echo "Menos de 2 subnets padrão na VPC. Parando."; exit 1; }
printf '  %s\n' "${SUBNETS[@]}"
DB_SUBNETS="$(printf '%s\n' "${SUBNETS[@]}" | awk '{print $1}' | paste -sd, -)"

AZS_OK="$(aws ec2 describe-instance-type-offerings --location-type availability-zone \
  --filters "Name=instance-type,Values=$INSTANCE_TYPE" \
  --query 'InstanceTypeOfferings[].Location' --output text)"
SERVER_SUBNET=""
for linha in "${SUBNETS[@]}"; do
  az="$(awk '{print $2}' <<<"$linha")"
  if grep -qw "$az" <<<"$AZS_OK"; then SERVER_SUBNET="$(awk '{print $1}' <<<"$linha")"; break; fi
done
[ -n "$SERVER_SUBNET" ] || { echo "Nenhuma zona com $INSTANCE_TYPE. Parando."; exit 1; }

ENGINE="$(aws rds describe-db-engine-versions --engine aurora-postgresql --engine-version 16 \
  --default-only --query 'DBEngineVersions[0].EngineVersion' --output text)"
[[ "$ENGINE" =~ ^16\.[0-9]+$ ]] || { echo "Não achei a versão padrão do Aurora PostgreSQL 16 (veio: $ENGINE)."; exit 1; }

echo; echo "== Parâmetros resolvidos =="
echo "  servidor: $INSTANCE_TYPE em $SERVER_SUBNET | coolify: $COOLIFY_MODE | painel: $PAINEL"
echo "  aurora postgresql $ENGINE | ACU $DB_MIN_ACU a $DB_MAX_ACU | subnets: $DB_SUBNETS"

echo; echo "== Template =="
aws cloudformation validate-template --template-body "file://$DIR/medbula.yml" \
  --query 'Description' --output text | cut -c1-80

if [ "$ACAO" != "aplicar" ]; then
  echo; echo "Modo plano: nada foi criado. Para criar: bash deploy.sh aplicar"
  exit 0
fi

: "${ADMIN_EMAIL:?exporte ADMIN_EMAIL antes de aplicar}"

PARAMS=(
  "VpcId=$VPC" "ServerSubnetId=$SERVER_SUBNET" "DbSubnetIds=$DB_SUBNETS"
  "InstanceType=$INSTANCE_TYPE" "DbEngineVersion=$ENGINE"
  "DbMinAcu=$DB_MIN_ACU" "DbMaxAcu=$DB_MAX_ACU"
  "AdminEmail=$ADMIN_EMAIL" "CoolifyMode=$COOLIFY_MODE" "PainelAcesso=$PAINEL"
  "CoolifyControlIp=${COOLIFY_IP:-}" "CoolifyPublicKey=${COOLIFY_PUBKEY:-}"
)

echo; echo "== Criando/atualizando o stack $STACK (o Aurora leva de 10 a 15 min) =="
aws cloudformation deploy \
  --stack-name "$STACK" \
  --template-file "$DIR/medbula.yml" \
  --capabilities CAPABILITY_NAMED_IAM \
  --tags Project=med-bula \
  --disable-rollback \
  --no-fail-on-empty-changeset \
  --parameter-overrides "${PARAMS[@]}"

echo; echo "== Saídas (sem segredos) =="
aws cloudformation describe-stacks --stack-name "$STACK" \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output table
