# Деплой субдомена id.прохук.рф (вход / регистрация / восстановление)

Решение владельца 30.11.2026: страницы идентификации живут на субдомене
`id.прохук.рф`. Приложение одно и то же (тот же процесс `prohook.service`),
разделение — на уровне nginx и серверного middleware
(`server/middleware/auth-host.ts`): на основном домене `/login`,
`/register`, `/reset-password` уезжают на субдомен (301), с субдомена
«неаутентичные» страницы возвращаются на основной. Для `127.0.0.1` /
`localhost` редиректов нет — dev и e2e работают как раньше.

## 1. DNS

A-запись `id` → тот же IP, что `прохук.рф` (vapeserver). Кириллический
домен в DNS-панели можно вводить как `id.прохук.рф` — панель сама
преобразует в punycode `id.xn--j1ahceql.xn--p1ai`.

## 2. Сертификат

```sh
sudo certbot --nginx -d xn--j1ahceql.xn--p1ai -d www.xn--j1ahceql.xn--p1ai \
  -d id.xn--j1ahceql.xn--p1ai --expand
```

## 3. nginx: server-блок для субдомена

Тот же upstream, что и основной сайт (127.0.0.1:3000 или порт юнита
`prohook.service`). Файл `/etc/nginx/sites-available/prohook-id.conf`:

```nginx
server {
    listen 443 ssl http2;
    server_name id.xn--j1ahceql.xn--p1ai;

    ssl_certificate     /etc/letsencrypt/live/xn--j1ahceql.xn--p1ai/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/xn--j1ahceql.xn--p1ai/privkey.pem;
    include             /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam         /etc/letsencrypt/ssl-dhparams.pem;

    # Заголовки безопасности — те же, что в основном блоке
    # (CSP и др. отдаёт сам Nitro через routeRules, дублировать не нужно).

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;                # важно: оригинальный Host,
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;  # его
        proxy_set_header X-Forwarded-Proto $scheme; # читает auth-host
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}

server {
    listen 80;
    server_name id.xn--j1ahceql.xn--p1ai;
    return 301 https://id.xn--j1ahceql.xn--p1ai$request_uri;
}
```

Проверить, что основной блок отдаёт `Host: $host` (а не
`proxy_set_header Host прохук.рф`) — middleware различает хосты по нему.

```sh
sudo ln -sf /etc/nginx/sites-available/prohook-id.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

## 4. Переменные окружения

`.env` сайта (vapeserver, перед рестартом `prohook.service` — проверить
живой туннель `prohook-telegram-relay`, иначе клин undici):

```
# Токен бота @prohook_app_bot (тот же, что в ProHook_MiniApp/server/.env
# как TELEGRAM_BOT_TOKEN). Сайт отправляет только sendMessage.
TELEGRAM_APP_BOT_TOKEN=<токен @prohook_app_bot>
# Общий секрет сайта и миниаппа (openssl rand -hex 32); то же значение
# в TELEGRAM_LINK_SECRET миниаппа.
TELEGRAM_LINK_SECRET=<hex>
# Доменные cookie: сессия с id.* действует на основном домене.
SESSION_COOKIE_DOMAIN=.xn--j1ahceql.xn--p1ai
NUXT_PUBLIC_COOKIE_DOMAIN=.xn--j1ahceql.xn--p1ai
```

`.env` миниаппа (ProHook_MiniApp/server/.env) + рестарт
`prohook-mini.service`:

```
TELEGRAM_LINK_SECRET=<тот же hex>
# Необязательно: базовый URL сайта для внутренних вызовов
# (по умолчанию уже https://xn--j1ahceql.xn--p1ai).
# PROHOOK_SITE_API_URL=https://xn--j1ahceql.xn--p1ai
```

## 5. Проверка после деплоя

```sh
curl -sI https://xn--j1ahceql.xn--p1ai/login | grep -i location
# → https://id.xn--j1ahceql.xn--p1ai/login
curl -sI https://id.xn--j1ahceql.xn--p1ai/catalog | grep -i location
# → https://xn--j1ahceql.xn--p1ai/catalog
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://xn--j1ahceql.xn--p1ai/api/internal/telegram/link
# → 403 (без x-service-token)
```

Вручную (мандат владельца: живые проверки в Telegram — только руками,
тестовые действия помечать «ТЕСТ», только chat_id 6939112736):
привязка из кабинета → код в боте → вход по коду → «забыл пароль».
