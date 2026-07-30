#!/usr/bin/env bash
#
# Установка news-reposter одной командой:
#   curl -fsSL https://raw.githubusercontent.com/wolkart/news-reposter/main/install.sh | bash
#
# Спрашивает две вещи. Всё остальное настраивается кнопками в самом боте.

set -euo pipefail

REPO="${REPO:-https://github.com/wolkart/news-reposter.git}"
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

# --- 0. Права и недостающие пакеты ---

# Ставить пакеты и разговаривать с демоном Docker может только root. Обычный
# VPS отдаёт root сразу; если человек вошёл под своим пользователем — работаем
# через sudo, а не падаем с невнятным Permission denied на середине.
SUDO=""
if [ "$(id -u)" != "0" ]; then
  command -v sudo > /dev/null 2>&1 ||
    die "Не хватает прав. Войди на сервер под root и запусти команду снова."
  SUDO="sudo"
fi

# На минимальных образах Ubuntu нет ни git, ни curl. Человек пришёл поставить
# продукт одной командой — он не должен уходить за пакетами руками и
# возвращаться. Отсюда же и dnf/yum: продукт обещан для Ubuntu, но упасть на
# соседнем дистрибутиве из-за одной строки было бы обидно.
install_pkg() {
  local pkg="$1"
  say "Ставлю ${pkg}…"
  if command -v apt-get > /dev/null 2>&1; then
    $SUDO apt-get update -qq > /dev/null 2>&1 || true
    $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$pkg" > /dev/null 2>&1 || true
  elif command -v dnf > /dev/null 2>&1; then
    $SUDO dnf install -y -q "$pkg" > /dev/null 2>&1 || true
  elif command -v yum > /dev/null 2>&1; then
    $SUDO yum install -y -q "$pkg" > /dev/null 2>&1 || true
  else
    die "Не знаю пакетный менеджер этой системы. Поставь $pkg сам и повтори команду."
  fi
  command -v "$pkg" > /dev/null 2>&1 || die "Не удалось поставить $pkg."
  ok "$pkg поставлен"
}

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
  command -v curl > /dev/null 2>&1 || install_pkg curl
  curl -fsSL https://get.docker.com | $SUDO sh > /dev/null 2>&1 || die "Не удалось поставить Docker"
  ok "Docker поставлен"
fi

# Свежепоставленный Docker слушается только root: в группу docker
# пользователя добавляют отдельной командой и с перезаходом в систему.
# Поэтому один раз решаем, каким вызовом работать дальше, и этот же вызов
# печатаем в подсказках — иначе скопированные из них команды не сработают.
DOCKER="docker"
if ! docker info > /dev/null 2>&1; then
  if [ -n "$SUDO" ] && $SUDO docker info > /dev/null 2>&1; then
    DOCKER="$SUDO docker"
  else
    die "Docker установлен, но не запущен. Запусти его: ${SUDO:+$SUDO }systemctl start docker
     — и повтори команду."
  fi
fi

$DOCKER compose version > /dev/null 2>&1 || die "Нет docker compose. Обнови Docker до свежей версии."

# --- 2. Код ---

if [ -d "$DIR/.git" ]; then
  say "Обновляю код в ${DIR}…"
  git -C "$DIR" pull --ff-only > /dev/null 2>&1 || true
  ok "Обновлено"
else
  command -v git > /dev/null 2>&1 || install_pkg git
  say "Скачиваю код в ${DIR}…"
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
$DOCKER compose up -d --build || die "Контейнер не поднялся. Логи: cd $DIR && $DOCKER compose logs"

sleep 3
$DOCKER compose ps --status running --quiet | grep -q . || {
  $DOCKER compose logs --tail 30
  die "Контейнер стартовал и упал. Логи выше."
}

cat > /dev/tty <<TEXT

$(printf '\033[32m✓ Готово.\033[0m')

Открой своего бота в Telegram и нажми /start.

Дальше всё кнопками: канал для публикации, ключ OpenRouter,
источники, промпт, модель. В код заходить не нужно.

  Логи:       cd $DIR && $DOCKER compose logs -f
  Остановить: cd $DIR && $DOCKER compose down
  Обновить:   cd $DIR && git pull && $DOCKER compose up -d --build

TEXT
