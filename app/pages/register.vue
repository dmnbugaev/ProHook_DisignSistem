<script setup lang="ts">
import type { SessionUser } from "~~/shared/types/account";
import { validateRegistration } from "~~/shared/utils/account";

usePageSeo(
  "Регистрация",
  "Создайте аккаунт ПроХук: бонусы, личные данные и доступ к каталогу 18+. Пароль не нужен — вход по коду из Telegram.",
);

// Регистрация без пароля (решение владельца 30.11.2026): профиль →
// привязка Telegram через deep-link @prohook_app_bot → аккаунт создан,
// вход дальше всегда по коду из чата.
type Step = "profile" | "link";
const step = ref<Step>("profile");
const form = reactive({
  lastName: "",
  firstName: "",
  middleName: "",
  dateOfBirth: "",
  phone: "",
  consent: false,
});
const errors = ref<Record<string, string>>({});
const failure = ref("");
const pending = ref(false);
const formElement = ref<HTMLFormElement>();
const route = useRoute();
const target = computed(() => {
  const redirect =
    typeof route.query.redirect === "string" ? route.query.redirect : "";
  return redirect.startsWith("/") && !redirect.startsWith("//")
    ? redirect
    : "/account";
});
// Дата рождения печатается подряд в одном поле: 15062008 → 15.06.2008.
// Точки вставляются автоматически, переключаться между сегментами не нужно.
const birthDate = ref("");
function onBirthInput(value: string) {
  // Вставка ISO-даты из браузерного автозаполнения — переставляем сегменты.
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  const raw = iso ? `${iso[3]}${iso[2]}${iso[1]}` : value.replace(/\D/g, "");
  const digits = raw.slice(0, 8);
  let formatted = digits.slice(0, 2);
  if (digits.length > 2) formatted += `.${digits.slice(2, 4)}`;
  if (digits.length > 4) formatted += `.${digits.slice(4, 8)}`;
  birthDate.value = formatted;
  form.dateOfBirth = formatted;
}

const deepLink = ref("");
const pendingId = ref("");
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let pollDeadline = 0;

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = undefined;
}
onBeforeUnmount(stopPolling);

// Поллинг статуса: бот подтверждает deep-link → сервер создаёт аккаунт
// и открывает сессию в этом же браузере.
async function pollStatus() {
  if (step.value !== "link" || !pendingId.value) return;
  try {
    const status = await $fetch<{
      status: "pending" | "created" | "expired";
      user?: SessionUser;
      message?: string;
    }>("/api/auth/register/status", {
      query: { id: pendingId.value },
      retry: 0,
    });
    if (status.status === "created" && status.user) {
      stopPolling();
      setSessionUser(status.user);
      // Только технический факт успешной регистрации: персональные данные
      // (ФИО, телефон, дата рождения) в аналитику не передаются.
      trackEvent("account_registration_success");
      await afterAuthNavigate(target.value);
      return;
    }
    if (status.status === "expired") {
      stopPolling();
      failure.value =
        status.message ??
        "Время на подтверждение истекло. Начните регистрацию заново.";
      return;
    }
  } catch {
    // Сетевая ошибка — не срываем поллинг, попробуем в следующем цикле.
  }
  if (Date.now() < pollDeadline) pollTimer = setTimeout(pollStatus, 2500);
  else {
    failure.value =
      "Время на подтверждение истекло. Начните регистрацию заново.";
  }
}

async function submit() {
  if (pending.value) return;
  failure.value = "";
  const validation = validateRegistration(form);
  errors.value = validation.errors;
  if (!validation.valid) {
    await nextTick();
    formElement.value
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
    return;
  }
  pending.value = true;
  try {
    const response = await $fetch<{
      status: string;
      pendingId: string;
      deepLink: string;
      expiresAt: number;
    }>("/api/auth/register", {
      method: "POST",
      body: validation.data,
      retry: 0,
    });
    deepLink.value = response.deepLink;
    pendingId.value = response.pendingId;
    pollDeadline = Math.min(
      response.expiresAt + 10_000,
      Date.now() + 16 * 60 * 1000,
    );
    step.value = "link";
    pollTimer = setTimeout(pollStatus, 2500);
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string> } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors) {
      errors.value = response.data.data.errors;
      await nextTick();
      formElement.value
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
    }
    failure.value =
      response.statusCode === 429
        ? "Слишком много попыток. Попробуйте через 15 минут."
        : response.statusCode === 409
          ? (response.data?.data?.errors?.phone ??
            "Регистрация с этим номером недоступна.")
          : "";
    if (!failure.value && !Object.keys(errors.value).length)
      failure.value = "Не удалось зарегистрироваться. Попробуйте позже.";
  } finally {
    pending.value = false;
  }
}

function backToProfile() {
  stopPolling();
  step.value = "profile";
  pendingId.value = "";
  deepLink.value = "";
  failure.value = "";
}
</script>

<template>
  <UiContainer class="page-shell auth-page">
    <UiBreadcrumbs
      :items="[{ label: 'Главная', to: '/' }, { label: 'Регистрация' }]"
    />
    <section class="auth-card auth-card--wide" aria-labelledby="register-title">
      <h1 id="register-title">Регистрация</h1>
      <p class="auth-intro">
        Личный кабинет ПроХук: бонусы за покупки и изображения товаров для
        совершеннолетних. Пароль не нужен — вход по коду из Telegram.
      </p>

      <form
        v-if="step === 'profile'"
        ref="formElement"
        class="auth-form"
        novalidate
        :aria-busy="pending"
        @submit.prevent="submit"
      >
        <fieldset :disabled="pending" class="auth-fields">
          <legend class="sr-only">Личные данные</legend>
          <UiField
            v-model="form.lastName"
            label="Фамилия"
            name="lastName"
            autocomplete="family-name"
            placeholder="Иванов"
            required
            maxlength="60"
            :error="errors.lastName"
          />
          <UiField
            v-model="form.firstName"
            label="Имя"
            name="firstName"
            autocomplete="given-name"
            placeholder="Иван"
            required
            maxlength="60"
            :error="errors.firstName"
          />
          <UiField
            v-model="form.middleName"
            label="Отчество"
            name="middleName"
            autocomplete="additional-name"
            placeholder="Иванович"
            required
            maxlength="60"
            :error="errors.middleName"
          />
          <UiField
            :model-value="birthDate"
            label="Дата рождения"
            name="dateOfBirth"
            type="text"
            inputmode="numeric"
            autocomplete="bday"
            placeholder="ДД.ММ.ГГГГ"
            required
            maxlength="10"
            hint="Например: 15062008. Изображения товаров в каталоге видны только совершеннолетним."
            :error="errors.dateOfBirth"
            @update:model-value="onBirthInput"
          />
          <UiField
            v-model="form.phone"
            label="Телефон"
            name="phone"
            type="tel"
            autocomplete="tel"
            placeholder="+7 (999) 123-45-67"
            required
            maxlength="32"
            :error="errors.phone"
          />
          <div>
            <UiCheckbox
              v-model="form.consent"
              name="consent"
              required
              label="Согласен(на) на обработку моих персональных данных (ФИО, дата рождения, телефон) для работы личного кабинета и бонусной программы, а также на отправку кодов входа в Telegram."
              :aria-invalid="!!errors.consent"
            />
            <p class="field__help register-consent">
              Коды входа доставляет бот @prohook_app_bot (сервисы Telegram
              находятся за пределами РФ). Текст согласия —
              <NuxtLink to="/personal-data"
                >Согласие на обработку персональных данных</NuxtLink
              >, подробности —
              <NuxtLink to="/privacy"
                >Политика обработки персональных данных</NuxtLink
              >.
            </p>
            <p
              v-if="errors.consent"
              class="field__help field__help--error"
              role="alert"
            >
              {{ errors.consent }}
            </p>
          </div>
        </fieldset>
        <p v-if="failure" role="alert" class="auth-failure">
          {{ failure }}
        </p>
        <div class="auth-actions">
          <UiButton type="submit" size="large" :loading="pending">{{
            pending ? "Регистрируем…" : "Продолжить"
          }}</UiButton>
          <NuxtLink to="/login" class="auth-switch"
            >Уже есть аккаунт? Войти</NuxtLink
          >
        </div>
      </form>

      <div v-else class="auth-form" aria-live="polite">
        <h2 class="link-title">Привяжите Telegram</h2>
        <ol class="link-steps">
          <li>
            Нажмите кнопку — откроется чат с ботом
            <strong>@prohook_app_bot</strong> в Telegram.
          </li>
          <li>Отправьте готовое сообщение кнопкой <strong>Start</strong>.</li>
          <li>
            Вернитесь сюда — аккаунт создастся автоматически, и вы сразу войдёте
            в кабинет.
          </li>
        </ol>
        <p class="field__help">
          Код привязки действует 15 минут. Коды входа дальше будут приходить в
          этот чат.
        </p>
        <div class="auth-actions">
          <a
            class="button button--large"
            :href="deepLink"
            target="_blank"
            rel="noopener"
            >Открыть Telegram</a
          >
          <UiButton variant="secondary" size="large" @click="backToProfile"
            >Назад</UiButton
          >
        </div>
        <p v-if="failure" role="alert" class="auth-failure">
          {{ failure }}
        </p>
        <p class="caption link-waiting" role="status">
          Ждём подтверждения из Telegram…
        </p>
      </div>
    </section>
  </UiContainer>
</template>

<style scoped>
.auth-page {
  padding-bottom: var(--section-space);
}
.auth-card {
  margin-top: 32px;
  max-width: 480px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-card);
  padding: clamp(24px, 4vw, 48px);
  background: var(--surface-subtle);
}
.auth-card--wide {
  max-width: 560px;
}
.auth-card h1 {
  font-size: clamp(36px, 4vw, 48px);
}
.auth-intro {
  margin: 16px 0 28px;
  color: var(--text-secondary);
  max-width: 44ch;
}
.auth-fields {
  display: grid;
  gap: 20px;
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.auth-failure {
  margin-top: 20px;
  color: var(--ink);
  font-weight: var(--weight-medium);
}
.auth-actions {
  margin-top: 28px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px 24px;
}
.auth-switch {
  font-size: var(--font-caption);
  text-decoration: underline;
}
.register-consent {
  margin-top: 10px;
}
.link-title {
  font-size: 20px;
  margin: 0 0 16px;
}
.link-steps {
  margin: 0 0 16px;
  padding-left: 20px;
  display: grid;
  gap: 8px;
}
.link-waiting {
  margin-top: 20px;
}
@media (max-width: 479px) {
  .auth-actions > .button {
    width: 100%;
  }
  /* HIG 44×44: самостоятельная CTA-ссылка под кнопкой формы */
  .auth-switch {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
}
</style>
