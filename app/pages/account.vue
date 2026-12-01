<script setup lang="ts">
import type { LoyaltyResponse, SessionUser } from "~~/shared/types/account";
import {
  formatDateOfBirth,
  formatPhone,
  fullName,
  pluralBonus,
} from "~~/shared/utils/account";

usePageSeo("Личный кабинет", "Бонусы ПроХук и личные данные.");
const { user, staffInbox } = useSessionUser();

// Инбокс сотрудников: свежие резервы и партнёрские заявки. Резервный канал
// оповещения на случай недоступности Telegram-уведомлений с хостинга.
interface InboxReservation {
  publicId: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  customerName: string;
  phone: string;
  storeName: string;
  storeAddress: string;
  comment: string;
  items: Array<{ name: string; quantity: number }>;
  telegramDelivered: boolean;
}
interface InboxPartnership {
  publicId: string;
  createdAt: string;
  name: string;
  phone: string;
  city: string;
  company: string;
  offer: string;
  telegramDelivered: boolean;
}
interface InboxResponse {
  reservations: InboxReservation[];
  partnerships: InboxPartnership[];
}
const inbox = ref<InboxResponse | null>(null);
const inboxPending = ref(false);
const inboxFailed = ref(false);
async function loadInbox() {
  if (!staffInbox.value || inboxPending.value) return;
  inboxPending.value = true;
  inboxFailed.value = false;
  try {
    inbox.value = await $fetch<InboxResponse>("/api/staff/inbox", {
      retry: 0,
    });
  } catch {
    inboxFailed.value = true;
  } finally {
    inboxPending.value = false;
  }
}
watch(
  () => [user.value?.id, staffInbox.value] as const,
  ([, allowed]) => {
    if (allowed) void loadInbox();
  },
  { immediate: true },
);
function inboxTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date);
}

// Бонусы грузятся явным запросом при появлении пользователя сессии:
// без гонки enabled-опции useAsyncData с обновлением session-user.
const loyalty = ref<LoyaltyResponse | null>(null);
const loyaltyPending = ref(true);
const loyaltyFailed = ref(false);
const loyaltyUnauthorized = ref(false);
const loyaltyMessage = ref(
  "Не удалось загрузить информацию о бонусах. Попробуйте позже.",
);
async function loadLoyalty() {
  if (!user.value) return;
  loyaltyPending.value = true;
  loyaltyFailed.value = false;
  try {
    loyalty.value = await $fetch<LoyaltyResponse>("/api/account/loyalty", {
      retry: 0,
    });
    // Сообщение статуса (например, «карта не привязана») показывается как есть.
    if (loyalty.value?.message) loyaltyMessage.value = loyalty.value.message;
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { message?: string } };
    };
    loyaltyUnauthorized.value = response.statusCode === 401;
    loyaltyMessage.value = response.data?.data?.message ?? loyaltyMessage.value;
    loyaltyFailed.value = true;
  } finally {
    loyaltyPending.value = false;
  }
}
watch(
  user,
  (value) => {
    if (value) void loadLoyalty();
  },
  { immediate: true },
);

const loggingOut = ref(false);
async function logout() {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await $fetch("/api/auth/logout", { method: "POST", retry: 0 });
    setSessionUser(null);
    await navigateTo("/login");
  } finally {
    loggingOut.value = false;
  }
}

// ---- Безопасность: Telegram-привязка, 2FA, отвязка --------------------

const route = useRoute();
const telegram = computed(() => user.value?.telegram2fa);
const hasPassword = computed(() => user.value?.hasPassword ?? false);

const linkState = ref<"idle" | "pending" | "linked" | "expired">("idle");
const linkDeepLink = ref("");
const linkPendingId = ref("");
const linkFailure = ref("");
let linkTimer: ReturnType<typeof setTimeout> | undefined;
function stopLinkPolling() {
  if (linkTimer) clearTimeout(linkTimer);
  linkTimer = undefined;
}
onBeforeUnmount(stopLinkPolling);

/** Запрос привязки: deep-link в бота + поллинг подтверждения. */
async function startLink() {
  if (!user.value || user.value.telegram2fa.linked) return;
  linkFailure.value = "";
  try {
    const response = await $fetch<{
      pendingId: string;
      deepLink: string;
    }>("/api/account/telegram/link-start", {
      // Пустое тело обязательно: guardJsonRequest требует JSON content-type,
      // который $fetch ставит только при наличии body.
      method: "POST",
      body: {},
      retry: 0,
    });
    linkPendingId.value = response.pendingId;
    linkDeepLink.value = response.deepLink;
    linkState.value = "pending";
    void pollLink(response.pendingId);
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { message?: string } };
    };
    linkFailure.value =
      response.data?.data?.message ??
      "Не удалось начать привязку. Попробуйте позже.";
  }
}

async function pollLink(pendingId: string) {
  try {
    const response = await $fetch<{
      status: "pending" | "linked" | "expired";
      user?: SessionUser;
    }>("/api/account/telegram/link-status", {
      query: { id: pendingId },
      retry: 0,
    });
    if (response.status === "linked" && response.user) {
      linkState.value = "linked";
      linkPendingId.value = "";
      setSessionUser(response.user);
      return;
    }
    if (response.status === "expired") {
      linkState.value = "expired";
      return;
    }
  } catch {
    // Сетевая ошибка — продолжаем поллинг.
  }
  linkTimer = setTimeout(() => void pollLink(pendingId), 2500);
}

async function cancelLink() {
  stopLinkPolling();
  if (linkPendingId.value)
    void $fetch("/api/account/telegram/link-cancel", {
      method: "POST",
      body: { pendingId: linkPendingId.value },
      retry: 0,
    }).catch(() => {});
  linkState.value = "idle";
  linkPendingId.value = "";
  linkDeepLink.value = "";
}

// Приход по якорю из напоминания (TwoFactorPrompt → /account#security)
// сразу открывает привязку.
watch(
  [user, () => route.hash] as const,
  ([value, hash]) => {
    if (value && hash === "#security" && !value.telegram2fa.linked)
      void startLink();
  },
  { immediate: true },
);

const togglePending = ref(false);
const toggleFailure = ref("");
async function setTfaEnabled(enabled: boolean) {
  if (togglePending.value) return;
  togglePending.value = true;
  toggleFailure.value = "";
  try {
    const response = await $fetch<{ user: SessionUser }>(
      "/api/account/telegram/2fa",
      { method: "POST", body: { enabled }, retry: 0 },
    );
    setSessionUser(response.user);
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { message?: string } };
    };
    toggleFailure.value =
      response.data?.data?.message ?? "Не удалось изменить настройку.";
  } finally {
    togglePending.value = false;
  }
}

const unlinkOpen = ref(false);
const unlinkPassword = ref("");
const unlinkPending = ref(false);
const unlinkError = ref("");
async function submitUnlink() {
  if (unlinkPending.value) return;
  unlinkPending.value = true;
  unlinkError.value = "";
  try {
    const response = await $fetch<{ user: SessionUser }>(
      "/api/account/telegram/unlink",
      {
        method: "POST",
        body: { password: unlinkPassword.value },
        retry: 0,
      },
    );
    setSessionUser(response.user);
    linkState.value = "idle";
    unlinkOpen.value = false;
    unlinkPassword.value = "";
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    unlinkError.value =
      response.data?.data?.errors?.password ??
      response.data?.data?.message ??
      "Не удалось отвязать Telegram.";
  } finally {
    unlinkPending.value = false;
  }
}
</script>

<template>
  <UiContainer class="page-shell account-page">
    <UiBreadcrumbs
      :items="[{ label: 'Главная', to: '/' }, { label: 'Личный кабинет' }]"
    />
    <section v-if="!user" class="account-gate" aria-labelledby="account-title">
      <h1 id="account-title">Личный кабинет</h1>
      <p>Войдите, чтобы получить доступ к личному кабинету.</p>
      <div class="account-gate__actions">
        <NuxtLink to="/login" class="button button--large">Войти</NuxtLink>
        <NuxtLink to="/register" class="button button--secondary button--large"
          >Зарегистрироваться</NuxtLink
        >
      </div>
    </section>
    <template v-else>
      <header class="account-header">
        <h1>Личный кабинет</h1>
        <p class="account-greeting">
          Здравствуйте, <strong>{{ fullName(user) }}</strong
          >!
        </p>
        <p class="caption">
          Телефон: {{ formatPhone(user.phone) }} · Дата рождения:
          {{ formatDateOfBirth(user.dateOfBirth) }}
        </p>
        <p v-if="!user.isAdult" class="account-note" role="note">
          Изображения товаров доступны только совершеннолетним пользователям.
        </p>
      </header>

      <section class="account-block" aria-labelledby="bonuses-title">
        <h2 id="bonuses-title">Мои бонусы</h2>
        <p v-if="loyaltyPending" class="account-bonus account-bonus--loading">
          Загружаем бонусы…
        </p>
        <template v-else-if="loyaltyFailed">
          <p v-if="loyaltyUnauthorized" class="account-bonus--error">
            Сессия истекла. Войдите заново, чтобы увидеть бонусы.
          </p>
          <template v-else>
            <p class="account-bonus--error">{{ loyaltyMessage }}</p>
            <UiButton variant="secondary" @click="loadLoyalty()"
              >Повторить</UiButton
            >
          </template>
        </template>
        <template v-else-if="loyalty?.status === 'ok'">
          <p class="account-bonus">
            {{ loyalty.balance }}
            <span>{{ pluralBonus(loyalty.balance ?? 0) }}</span>
          </p>
          <p class="caption">
            <template v-if="loyalty.loyaltyLevel"
              >Уровень: {{ loyalty.loyaltyLevel }}. </template
            ><template v-if="loyalty.discount"
              >Скидка по карте: {{ loyalty.discount }}. </template
            >Бонусами можно оплатить до 100% покупки на кассе магазинов ПроХук.
          </p>
        </template>
        <p v-else class="account-bonus--empty">{{ loyaltyMessage }}</p>
      </section>

      <section
        v-if="staffInbox"
        class="account-block"
        aria-labelledby="inbox-title"
      >
        <div class="account-inbox__header">
          <h2 id="inbox-title">Заявки сети</h2>
          <button
            type="button"
            class="text-link"
            :disabled="inboxPending"
            @click="loadInbox()"
          >
            {{ inboxPending ? "Обновляем…" : "Обновить" }}
          </button>
        </div>
        <p class="caption account-inbox__note">
          Резервный канал оповещения: свежие запросы на резерв и заявки на
          партнёрство, сохранённые сервером (включая недоставленные в Telegram).
          Данные видны только сотрудникам сети.
        </p>
        <p v-if="inboxFailed" class="account-bonus--error">
          Не удалось загрузить заявки. Попробуйте обновить позже.
        </p>
        <p
          v-else-if="
            !inboxPending &&
            !inbox?.reservations.length &&
            !inbox?.partnerships.length
          "
          class="caption"
        >
          Новых заявок нет.
        </p>
        <template v-else>
          <h3 class="account-inbox__heading">Запросы на резерв</h3>
          <ul v-if="inbox?.reservations.length" class="account-inbox">
            <li v-for="item in inbox.reservations" :key="item.publicId">
              <p class="account-inbox__title">
                <strong>{{ item.publicId }}</strong>
                · {{ inboxTime(item.createdAt) }}
                <span class="caption">{{
                  item.telegramDelivered
                    ? "Telegram: доставлено"
                    : "Telegram: не доставлено"
                }}</span>
              </p>
              <p class="caption">
                {{ item.customerName }} · {{ formatPhone(item.phone) }} ·
                {{ item.storeName
                }}<template v-if="item.storeAddress">
                  · {{ item.storeAddress }}</template
                >
              </p>
              <p class="caption">
                {{
                  item.items
                    .map((entry) => `${entry.name} ×${entry.quantity}`)
                    .join("; ")
                }}
              </p>
              <p v-if="item.comment" class="caption">
                Комментарий: {{ item.comment }}
              </p>
            </li>
          </ul>
          <p v-else class="caption">Запросов нет.</p>
          <h3 class="account-inbox__heading">Заявки на партнёрство</h3>
          <ul v-if="inbox?.partnerships.length" class="account-inbox">
            <li v-for="item in inbox.partnerships" :key="item.publicId">
              <p class="account-inbox__title">
                <strong>{{ item.publicId }}</strong>
                · {{ inboxTime(item.createdAt) }}
                <span class="caption">{{
                  item.telegramDelivered
                    ? "Telegram: доставлено"
                    : "Telegram: не доставлено"
                }}</span>
              </p>
              <p class="caption">
                {{ item.name }} · {{ formatPhone(item.phone) }} ·
                {{ item.city }} · {{ item.company }}
              </p>
              <p class="caption">{{ item.offer }}</p>
            </li>
          </ul>
          <p v-else class="caption">Заявок нет.</p>
        </template>
      </section>

      <section class="account-block" aria-labelledby="profile-title">
        <h2 id="profile-title">Личные данные</h2>
        <dl class="account-profile">
          <div>
            <dt>Фамилия</dt>
            <dd>{{ user.lastName }}</dd>
          </div>
          <div>
            <dt>Имя</dt>
            <dd>{{ user.firstName }}</dd>
          </div>
          <div>
            <dt>Отчество</dt>
            <dd>{{ user.middleName }}</dd>
          </div>
          <div>
            <dt>Дата рождения</dt>
            <dd>{{ formatDateOfBirth(user.dateOfBirth) }}</dd>
          </div>
          <div>
            <dt>Телефон</dt>
            <dd>{{ formatPhone(user.phone) }}</dd>
          </div>
        </dl>
      </section>

      <section
        id="security"
        class="account-block"
        aria-labelledby="security-title"
      >
        <h2 id="security-title">Безопасность</h2>
        <template v-if="!telegram?.linked">
          <p class="caption security-note">
            Привяжите Telegram — коды входа и восстановления пароля будут
            приходить в чат бота <strong>@prohook_app_bot</strong>. Пока чат не
            привязан, аккаунт защищён только паролем.
          </p>
          <template v-if="linkState === 'pending'">
            <ol class="security-steps">
              <li>
                Нажмите «Открыть Telegram» — откроется чат с ботом
                @prohook_app_bot.
              </li>
              <li>Отправьте готовое сообщение кнопкой Start.</li>
              <li>Вернитесь сюда — привязка подтвердится автоматически.</li>
            </ol>
            <div class="security-actions">
              <a
                class="button"
                :href="linkDeepLink"
                target="_blank"
                rel="noopener"
                >Открыть Telegram</a
              >
              <UiButton variant="secondary" @click="cancelLink"
                >Отменить</UiButton
              >
            </div>
            <p class="caption security-waiting" role="status">
              Ждём подтверждения из Telegram…
            </p>
          </template>
          <template v-else-if="linkState === 'expired'">
            <p class="caption">
              Время на подтверждение истекло.
              <button type="button" class="text-link" @click="startLink">
                Запросить новую ссылку
              </button>
            </p>
          </template>
          <template v-else>
            <div class="security-actions">
              <UiButton :loading="false" @click="startLink"
                >Привязать Telegram</UiButton
              >
            </div>
          </template>
          <p v-if="linkFailure" role="alert" class="security-error">
            {{ linkFailure }}
          </p>
        </template>
        <template v-else>
          <dl class="security-profile">
            <div>
              <dt>Telegram</dt>
              <dd>
                @{{ telegram.username ?? "привязан" }}
                <span class="caption">— коды входа приходят в этот чат</span>
              </dd>
            </div>
          </dl>
          <div v-if="hasPassword" class="security-toggle">
            <UiCheckbox
              :model-value="telegram.enabled"
              name="telegram2fa"
              label="Требовать код из Telegram при входе"
              :aria-invalid="!!toggleFailure"
              @update:model-value="setTfaEnabled"
            />
            <p v-if="toggleFailure" role="alert" class="security-error">
              {{ toggleFailure }}
            </p>
          </div>
          <p v-else class="caption security-note">
            Вход этого аккаунта всегда по коду из Telegram — пароль не
            установлен.
          </p>
          <div v-if="unlinkOpen" class="security-unlink">
            <UiField
              v-model="unlinkPassword"
              label="Пароль для отвязки"
              name="unlink-password"
              type="password"
              autocomplete="current-password"
              placeholder="••••••••"
              required
              maxlength="128"
              :error="unlinkError"
            />
            <div class="security-actions">
              <UiButton :loading="unlinkPending" @click="submitUnlink"
                >Отвязать</UiButton
              >
              <UiButton
                variant="secondary"
                :disabled="unlinkPending"
                @click="unlinkOpen = false"
                >Не отвязывать</UiButton
              >
            </div>
          </div>
          <div v-else-if="hasPassword" class="security-actions">
            <UiButton variant="secondary" @click="unlinkOpen = true"
              >Отвязать Telegram</UiButton
            >
          </div>
        </template>
      </section>

      <div class="account-actions">
        <UiButton
          variant="secondary"
          size="large"
          :loading="loggingOut"
          @click="logout"
          >Выйти</UiButton
        >
      </div>
    </template>
  </UiContainer>
</template>

<style scoped>
.account-page {
  padding-bottom: var(--section-space);
}
.account-gate,
.account-header {
  margin-top: 32px;
}
.account-gate h1,
.account-header h1 {
  font-size: clamp(36px, 4vw, 56px);
}
.account-gate p {
  margin: 16px 0 28px;
  max-width: 40ch;
}
.account-gate__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}
.account-greeting {
  margin: 16px 0 8px;
  font-size: 20px;
}
.account-note {
  margin-top: 12px;
  padding: 12px 16px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-control);
  color: var(--text-secondary);
  max-width: 60ch;
}
.account-block {
  margin-top: 40px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-card);
  padding: clamp(20px, 3vw, 40px);
  background: var(--surface-subtle);
}
.account-block h2 {
  font-size: 20px;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  margin-bottom: 20px;
}
.account-bonus {
  font-size: clamp(40px, 5vw, 64px);
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.1;
}
.account-bonus span {
  font-size: 0.5em;
  font-weight: 700;
  color: var(--text-secondary);
}
.account-bonus--loading {
  color: var(--text-secondary);
  font-size: 20px;
  font-weight: 400;
}
.account-bonus--error,
.account-bonus--empty {
  color: var(--text-secondary);
  max-width: 56ch;
}
.account-block .button {
  margin-top: 16px;
}
.account-profile {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 20px 32px;
  margin: 0;
}
.account-profile dt {
  font-size: var(--font-caption);
  color: var(--text-secondary);
  margin-bottom: 4px;
}
.account-profile dd {
  margin: 0;
  font-size: 17px;
}
/* Свой класс у блока Telegram в «Безопасности»: чтобы автотесты адресовали
   «Личные данные» через .account-profile однозначно. */
.security-profile {
  display: grid;
  gap: 20px 32px;
  margin: 0;
}
.security-profile dt {
  font-size: var(--font-caption);
  color: var(--text-secondary);
  margin-bottom: 4px;
}
.security-profile dd {
  margin: 0;
  font-size: 17px;
}
.account-inbox__note {
  margin-bottom: 20px;
}
.account-inbox__header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 16px;
}
.account-inbox__header h2 {
  margin-bottom: 0;
}
.account-inbox__heading {
  font-size: 15px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-secondary);
  margin-top: 24px;
}
.account-inbox {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: grid;
  gap: 16px;
}
.account-inbox li {
  border: 1px solid var(--separator);
  border-radius: var(--radius-control);
  padding: 12px 16px;
  display: grid;
  gap: 4px;
}
.account-inbox__title {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
}
.account-actions {
  margin-top: 32px;
}
.security-note {
  max-width: 60ch;
  margin: 0;
}
.security-steps {
  margin: 12px 0 0;
  padding-left: 20px;
  display: grid;
  gap: 6px;
}
.security-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
}
.security-waiting {
  margin-top: 12px;
}
.security-error {
  margin-top: 12px;
  color: var(--ink);
  font-weight: var(--weight-medium);
}
.security-toggle {
  margin-top: 16px;
}
.security-unlink {
  margin-top: 20px;
  max-width: 420px;
  display: grid;
  gap: 4px;
}
</style>
