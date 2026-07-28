#!/usr/bin/env bash
#
# Установка news-reposter одной командой:
#   curl -fsSL https://raw.githubusercontent.com/ПОЛЬЗОВАТЕЛЬ/news-reposter/main/install.sh | bash
#
# Спрашивает две вещи. Всё остальное настраивается кнопками в самом боте.

set -euo pipefail

REPO="${REPO:-https://github.com/ПОЛЬЗОВАТЕЛЬ/news-reposter.git}"
DIR="${DIR:-$HOME/news-reposter}"

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31m✗ %s\033[0m\n\n' "$*" >&2; exit 1; }

# Скрипт может прийти по конвейеру из curl — тогда stdin занят,
# и читать ответы надо с терминала напрямую.
ask() {
  local prompt="$1" answer=""
  while [ -z "$answer" ]; do
    printf '%s' "$prompt" > /dev/tty
    read -r answer < /dev/tty
  done
  printf '%s' "$answer"
}

say "news-reposter — установка"

# --- 1. Docker ---

if command -v docker > /dev/null 2>&1; then
  ok "Docker уже стоит"
elif [ "$(uname -s)" = "Darwin" ]; then
  # На macOS Docker ставится приложением, а не скриптом: get.docker.com
  # рассчитан на Linux и здесь молча не сработает.
  die "Нужен Docker Desktop. Скачай его на https://docker.com/products/docker-desktop,
     установи, запусти — и запусти эту команду снова."
else
  say "Ставлю Docker…"
  command -v curl > /dev/null 2>&1 || die "Нужен curl. Поставь его: apt install curl"
  curl -fsSL https://get.docker.com | sh > /dev/null 2>&1 || die "Не удалось поставить Docker"
  ok "Docker поставлен"
fi

docker info > /dev/null 2>&1 || die "Docker установлен, но не запущен. Запусти его и повтори команду."

docker compose version > /dev/null 2>&1 || die "Нет docker compose. Обнови Docker до свежей версии."

# --- 2. Код ---

if [ -d "$DIR/.git" ]; then
  say "Обновляю код в $DIR…"
  git -C "$DIR" pull --ff-only > /dev/null 2>&1 || true
  ok "Обновлено"
else
  say "Скачиваю код в $DIR…"
  command -v git > /dev/null 2>&1 || die "Нужен git. Поставь его: apt install git"
  git clone --depth 1 "$REPO" "$DIR" > /dev/null 2>&1 || die "Не удалось скачать репозиторий"
  ok "Скачано"
fi

cd "$DIR"

# --- 3. Ключи ---

if [ -f .env ]; then
  ok ".env уже есть, оставляю как был"
else
  cat > /dev/tty <<'TEXT'

Нужны две вещи. Остальное настроишь кнопками в боте.

  1. Токен бота — открой @BotFather, отправь /newbot,
     заведи бота ОТДЕЛЬНОГО под этот проект.
     Токен выглядит так: 8123456789:AAF-xxxxxxxxxxxxxxxx

  2. Твой chat id — открой @userinfobot и нажми Start.
     Это число вида 123456789. Туда бот будет писать отчёты.

TEXT

  TOKEN=$(ask "Токен бота: ")
  ADMIN=$(ask "Твой chat id: ")

  cat > .env <<EOF
TELEGRAM_BOT_TOKEN=$TOKEN
ADMIN_CHAT_ID=$ADMIN
DB_PATH=data/reposter.db
EOF

  chmod 600 .env
  ok "Ключи записаны в .env (доступ только владельцу)"
fi

# --- 4. Запуск ---

say "Собираю и запускаю…"
mkdir -p data
docker compose up -d --build || die "Контейнер не поднялся. Логи: cd $DIR && docker compose logs"

sleep 3
docker compose ps --status running --quiet | grep -q . || {
  docker compose logs --tail 30
  die "Контейнер стартовал и упал. Логи выше."
}

cat > /dev/tty <<TEXT

$(printf '\033[32m✓ Готово.\033[0m')

Открой своего бота в Telegram и нажми /start.

Дальше всё кнопками: канал для публикации, ключ OpenRouter,
источники, промпт, модель. В код заходить не нужно.

  Логи:       cd $DIR && docker compose logs -f
  Остановить: cd $DIR && docker compose down
  Обновить:   cd $DIR && git pull && docker compose up -d --build

TEXT
