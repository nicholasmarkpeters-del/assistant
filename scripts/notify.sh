#!/usr/bin/env bash
# notify.sh — send a message to Telegram from a shell script or long-running task
#
# Usage: ./scripts/notify.sh "Your message here"
#
# Reads TELEGRAM_BOT_TOKEN and ALLOWED_CHAT_ID from .env in the project root.
# Use this inside scheduled tasks or long scripts to send progress updates.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$PROJECT_ROOT/.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "Error: .env not found at $ENV_FILE" >&2
  exit 1
fi

# Parse .env
BOT_TOKEN=""
CHAT_ID=""
while IFS='=' read -r key value; do
  # Strip comments and whitespace
  key="${key%%#*}"
  key="${key// /}"
  value="${value%%#*}"
  value="${value#"${value%%[![:space:]]*}"}"  # ltrim
  value="${value%"${value##*[![:space:]]}"}"  # rtrim
  # Strip surrounding quotes
  value="${value#\"}"
  value="${value%\"}"
  value="${value#\'}"
  value="${value%\'}"

  case "$key" in
    TELEGRAM_BOT_TOKEN) BOT_TOKEN="$value" ;;
    ALLOWED_CHAT_ID) CHAT_ID="$value" ;;
  esac
done < "$ENV_FILE"

if [ -z "$BOT_TOKEN" ]; then
  echo "Error: TELEGRAM_BOT_TOKEN not set in .env" >&2
  exit 1
fi

if [ -z "$CHAT_ID" ]; then
  echo "Error: ALLOWED_CHAT_ID not set in .env" >&2
  exit 1
fi

MESSAGE="${1:-}"
if [ -z "$MESSAGE" ]; then
  echo "Usage: $0 \"Your message here\"" >&2
  exit 1
fi

# URL-encode the message
ENCODED=$(python3 -c "import urllib.parse, sys; print(urllib.parse.quote(sys.argv[1]))" "$MESSAGE" 2>/dev/null \
  || node -e "process.stdout.write(encodeURIComponent(process.argv[1]))" "$MESSAGE")

RESPONSE=$(curl -s -X POST \
  "https://api.telegram.org/bot${BOT_TOKEN}/sendMessage" \
  -d "chat_id=${CHAT_ID}&text=${ENCODED}&parse_mode=HTML")

if echo "$RESPONSE" | grep -q '"ok":true'; then
  echo "Sent: $MESSAGE"
else
  echo "Failed to send: $RESPONSE" >&2
  exit 1
fi
