#!/usr/bin/env bash
#
# Удаление news-reposter одной командой:
#   curl -fsSL https://raw.githubusercontent.com/wolkart/news-reposter/main/uninstall.sh | bash
#
# Снимает только этот продукт. Docker, чужие контейнеры, образы и тома
# остаются на месте — ищем строго по метке проекта, а не по догадкам.

set -euo pipefail

PROJECT="${PROJECT:-news-reposter}"
DIR="${DIR:-$HOME/news-reposter}"
LABEL="label=com.docker.compose.project=$PROJECT"

ASSUME_YES=0
[ "${1:-}" = "--yes" ] && ASSUME_YES=1

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31m✗ %s\033[0m\n\n' "$*" >&2; exit 1; }

# Скрипт может прийти по конвейеру из curl — тогда stdin занят,
# и читать ответ надо с терминала напрямую.
ask() {
  local answer=""
  printf '%s' "$1" > /dev/tty
  read -r answer < /dev/tty
  printf '%s' "$answer"
}

say "news-reposter — удаление"

# --- Права: те же правила, что и при установке ---

SUDO=""
if [ "$(id -u)" != "0" ]; then
  command -v sudo > /dev/null 2>&1 ||
    die "Не хватает прав. Войди на сервер под root и запусти команду снова."
  SUDO="sudo"
fi

command -v docker > /dev/null 2>&1 || die "Docker на этой машине не найден — удалять нечего."

DOCKER="docker"
if ! docker info > /dev/null 2>&1; then
  if [ -n "$SUDO" ] && $SUDO docker info > /dev/null 2>&1; then
    DOCKER="$SUDO docker"
  else
    die "Docker установлен, но не запущен. Запусти его: ${SUDO:+$SUDO }systemctl start docker
     — и повтори команду."
  fi
fi

# --- 1. Что вообще есть ---

# Ищем по метке, которую Docker сам ставит на всё, что создал этот проект.
# Имена не угадываем: тот, кто ставил в другой каталог, получил другие имена,
# и хардкод молча не нашёл бы ничего — худший исход для деинсталлятора.
CONTAINERS=$($DOCKER ps -aq --filter "$LABEL" || true)
VOLUMES=$($DOCKER volume ls -q --filter "$LABEL" || true)
NETWORKS=$($DOCKER network ls -q --filter "$LABEL" || true)
IMAGES=$($DOCKER images -q "${PROJECT}-reposter" || true)

DIR_FOUND=""
# rm -rf по переменной — место, где ошибка стоит дороже всего. Удаляем каталог,
# только если внутри лежит именно наш продукт.
if [ -n "$DIR" ] && [ -f "$DIR/docker-compose.yml" ] && [ -f "$DIR/Dockerfile" ]; then
  DIR_FOUND="$DIR"
fi

if [ -z "$CONTAINERS$VOLUMES$NETWORKS$IMAGES$DIR_FOUND" ]; then
  ok "Ничего не найдено — этот продукт на машине не стоит."
  printf '\n'
  exit 0
fi

say "Нашёл вот это:"
[ -n "$CONTAINERS" ] && $DOCKER ps -a --filter "$LABEL" --format '  контейнер  {{.Names}}  ({{.Status}})'
[ -n "$IMAGES" ]     && printf '  образ      %s\n' "${PROJECT}-reposter"
[ -n "$VOLUMES" ]    && printf '  том        %s\n' $VOLUMES
[ -n "$NETWORKS" ]   && $DOCKER network ls --filter "$LABEL" --format '  сеть       {{.Name}}'
[ -n "$DIR_FOUND" ]  && printf '  каталог    %s  (вместе с .env)\n' "$DIR_FOUND"

# --- 2. Копия базы ---

BACKUP=""
if [ -n "$VOLUMES" ] || [ -n "$CONTAINERS" ]; then
  BACKUP="$HOME/${PROJECT}-backup-$(date +%F).db"
  [ -e "$BACKUP" ] && BACKUP="$HOME/${PROJECT}-backup-$(date +%F-%H%M).db"
fi

# Достаём базу ДО удаления и до вопроса: человек должен знать, спасли мы
# настройки или нет, ещё когда решает, удалять ли вообще.
save_db() {
  local container
  container=$(printf '%s' "$CONTAINERS" | head -n 1)

  if [ -n "$container" ]; then
    $DOCKER cp "$container:/app/data/reposter.db" "$BACKUP" > /dev/null 2>&1 || return 1
  elif [ -n "$IMAGES" ] && [ -n "$VOLUMES" ]; then
    # Контейнера уже нет, а том остался — поднимаем одноразовый из своего же
    # образа. Тянуть ради копирования одного файла чужой образ из сети незачем.
    $DOCKER run --rm -v "$(printf '%s' "$VOLUMES" | head -n 1)":/data -v "$HOME":/out \
      --entrypoint sh "${PROJECT}-reposter" \
      -c "cp /data/reposter.db /out/$(basename "$BACKUP")" > /dev/null 2>&1 || return 1
  else
    return 1
  fi

  # Проверяем сам файл, а не код возврата копирования: сказать «настройки
  # сохранены» и оставить человека без файла — худшая из возможных ошибок
  # в этом скрипте, дальше идёт необратимое удаление.
  [ -s "$BACKUP" ]
}

if [ -n "$BACKUP" ]; then
  if save_db; then
    chmod 600 "$BACKUP" 2>/dev/null || true
    printf '\n'
    ok "Настройки сохранены: $BACKUP"
    warn "Внутри ключ провайдера — храни этот файл как пароль."
  else
    BACKUP=""
    printf '\n'
    warn "Копию настроек снять не удалось — базы нет или она недоступна."
    warn "Если удалить, канал, ключ и источники придётся вводить заново."
  fi
fi

# --- 3. Подтверждение ---

if [ "$ASSUME_YES" = "0" ]; then
  printf '\n'
  # Не «y»: его жмут не глядя. Слово целиком заставляет прочитать список выше.
  answer=$(ask 'Удалить всё перечисленное? Напиши слово удалить: ')
  if [ "$answer" != "удалить" ]; then
    # Копию базы сняли до вопроса — значит на отказе её надо убрать,
    # иначе «ничего не тронуто» окажется неправдой на один файл.
    [ -n "$BACKUP" ] && rm -f "$BACKUP"
    die "Отменено. Ничего не тронуто."
  fi
fi

# --- 4. Удаление ---

say "Удаляю…"

if [ -n "$CONTAINERS" ]; then
  $DOCKER rm -f $CONTAINERS > /dev/null 2>&1 || die "Не удалось удалить контейнер."
  ok "Контейнер удалён"
fi

if [ -n "$VOLUMES" ]; then
  $DOCKER volume rm $VOLUMES > /dev/null 2>&1 || die "Не удалось удалить том с базой."
  ok "Том с базой удалён"
fi

if [ -n "$NETWORKS" ]; then
  # Сеть могла уйти вместе с контейнерами — это не ошибка.
  $DOCKER network rm $NETWORKS > /dev/null 2>&1 || true
  ok "Сеть удалена"
fi

if [ -n "$IMAGES" ]; then
  $DOCKER rmi $IMAGES > /dev/null 2>&1 || warn "Образ занят чем-то ещё, оставил на месте"
  ok "Образ удалён"
fi

if [ -n "$DIR_FOUND" ]; then
  rm -rf "$DIR_FOUND"
  ok "Каталог удалён вместе с .env"
fi

# --- 5. Отчёт ---

cat > /dev/tty <<TEXT

$(printf '\033[32m✓ Готово. news-reposter снят с этой машины.\033[0m')

Не тронуто:

  • сам Docker — он мог стоять здесь до нас;
  • все остальные контейнеры, образы и тома;
  • ничего за пределами этого проекта: ни автозапуска, ни правил сети,
    ни заданий по расписанию — их продукт и не создавал.
TEXT

if [ -n "$BACKUP" ]; then
  cat > /dev/tty <<TEXT

Настройки лежат здесь: $BACKUP

Поставить заново:
  curl -fsSL https://raw.githubusercontent.com/wolkart/news-reposter/main/install.sh | bash

Вернуть настройки в свежую установку (после установки, одной строкой):
  cd $DIR && $DOCKER compose stop && $DOCKER compose cp "$BACKUP" reposter:/app/data/reposter.db && $DOCKER compose start

TEXT
else
  cat > /dev/tty <<TEXT

Поставить заново:
  curl -fsSL https://raw.githubusercontent.com/wolkart/news-reposter/main/install.sh | bash

TEXT
fi
