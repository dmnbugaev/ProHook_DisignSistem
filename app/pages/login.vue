<script setup lang="ts">
import type { SessionUser } from "~~/shared/types/account";
import { validateLogin } from "~~/shared/utils/account";

usePageSeo(
  "Вход в личный кабинет",
  "Войдите по номеру телефона — с паролем или кодом из Telegram.",
);

type Step = "phone" | "password" | "code";
const step = ref<Step>("phone");
const phone = ref("");
const password = ref("");
const code = ref("");
const challengeId = ref("");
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
const AUTH_PATHS = ["/login", "/register", "/reset-password"];
/** Субдомен id.* — обычные страницы открываем на основном домене. */
async function finishLogin(user: SessionUser) {
  setSessionUser(user);
  // Только технический факт успешного входа: без телефона, имени и
  // иных персональных данных.
  trackEvent("account_login_success");
  const host = window.location.hostname;
  if (host.startsWith("id.") && !AUTH_PATHS.includes(target.value)) {
    window.location.assign(
      `${window.location.protocol}//${host.slice(3)}${target.value}`,
    );
    return;
  }
  await navigateTo(target.value);
}

interface LoginResponse {
  status: "ok" | "code_required" | "2fa_required";
  user?: SessionUser;
  challengeId?: string;
  delivered?: boolean;
  fatal?: boolean;
}

/** Одинаковая обработка 422/429/401 для всех шагов входа. */
function describeError(statusCode: number | undefined, message?: string) {
  if (statusCode === 429)
    return "Слишком много попыток. Попробуйте через 15 минут.";
  return message ?? "Неверный телефон или пароль.";
}

async function callApi(path: string, body: Record<string, string>) {
  return $fetch<LoginResponse>(path, { method: "POST", body, retry: 0 });
}

function focusInvalid() {
  nextTick(() => {
    formElement.value
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  });
}

// Шаг 1: телефон → какой второй шаг показывает сервер.
async function submitPhone() {
  if (pending.value) return;
  failure.value = "";
  errors.value = /^\+?[\d\s()-]{10,}$/.test(phone.value.trim())
    ? {}
    : { phone: "Укажите телефон в формате +7 (999) 123-45-67." };
  if (Object.keys(errors.value).length) {
    focusInvalid();
    return;
  }
  pending.value = true;
  try {
    const mode = await $fetch<{ mode: "password" | "code" }>(
      "/api/auth/login/identify",
      { method: "POST", body: { phone: phone.value.trim() }, retry: 0 },
    );
    if (mode.mode === "code") {
      await requestCode();
      return;
    }
    step.value = "password";
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value = describeError(
      response.statusCode,
      response.data?.data?.message,
    );
  } finally {
    pending.value = false;
  }
}

// Шаг 2а: кодовый вход (passwordless-аккаунты) и шаг 2б: пароль → 2FA.
// Без guard по pending: submitPhone вызывает это с уже поднятым pending,
// поле кнопки на время запроса отключено через fieldset.
async function requestCode() {
  failure.value = "";
  pending.value = true;
  try {
    const response = await callApi("/api/auth/login", {
      phone: phone.value.trim(),
    });
    if (response.status === "code_required") {
      challengeId.value = response.challengeId ?? "";
      step.value = "code";
      startResendTimer();
      if (response.delivered === false)
        failure.value =
          "Не удалось отправить код. Убедитесь, что у вас открыт чат с ботом @prohook_app_bot, и отправите код ещё раз.";
    }
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value = describeError(
      response.statusCode,
      response.data?.data?.message,
    );
  } finally {
    pending.value = false;
  }
}

async function submitPassword() {
  if (pending.value) return;
  failure.value = "";
  const validation = validateLogin({
    phone: phone.value,
    password: password.value,
  });
  errors.value = validation.errors;
  if (!validation.valid) {
    focusInvalid();
    return;
  }
  pending.value = true;
  try {
    const response = await callApi("/api/auth/login", {
      phone: validation.data.phone,
      password: validation.data.password,
    });
    if (response.status === "ok" && response.user) {
      await finishLogin(response.user);
      return;
    }
    if (response.status === "2fa_required") {
      challengeId.value = response.challengeId ?? "";
      step.value = "code";
      startResendTimer();
      if (response.delivered === false)
        failure.value =
          "Не удалось отправить код. Убедитесь, что у вас открыт чат с ботом @prohook_app_bot, и отправите код ещё раз.";
    }
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value = describeError(
      response.statusCode,
      response.data?.data?.message,
    );
  } finally {
    pending.value = false;
  }
}

// Шаг 3: код из Telegram.
const resendSeconds = ref(0);
let resendTimer: ReturnType<typeof setInterval> | undefined;
function startResendTimer() {
  resendSeconds.value = 60;
  if (resendTimer) clearInterval(resendTimer);
  resendTimer = setInterval(() => {
    resendSeconds.value -= 1;
    if (resendSeconds.value <= 0 && resendTimer) clearInterval(resendTimer);
  }, 1000);
}
onBeforeUnmount(() => resendTimer && clearInterval(resendTimer));

async function submitCode() {
  if (pending.value) return;
  failure.value = "";
  errors.value = /^\d{6}$/.test(code.value.trim())
    ? {}
    : { code: "Код — шесть цифр." };
  if (Object.keys(errors.value).length) {
    focusInvalid();
    return;
  }
  pending.value = true;
  try {
    const response = await callApi("/api/auth/login/verify", {
      challengeId: challengeId.value,
      code: code.value.trim(),
    });
    if (response.status === "ok" && response.user) {
      await finishLogin(response.user);
      return;
    }
    failure.value = "Неверный код.";
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value = describeError(
      response.statusCode,
      response.data?.data?.message,
    );
  } finally {
    pending.value = false;
  }
}

async function resendCode() {
  if (pending.value || resendSeconds.value > 0) return;
  failure.value = "";
  pending.value = true;
  try {
    await $fetch("/api/auth/login/resend", {
      method: "POST",
      body: { challengeId: challengeId.value },
      retry: 0,
    });
    startResendTimer();
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { message?: string } };
    };
    failure.value = response.data?.data?.message ?? "Не удалось отправить код.";
  } finally {
    pending.value = false;
  }
}

function backToPhone() {
  step.value = "phone";
  password.value = "";
  code.value = "";
  challengeId.value = "";
  errors.value = {};
  failure.value = "";
}
</script>

<template>
  <UiContainer class="page-shell auth-page">
    <UiBreadcrumbs
      :items="[{ label: 'Главная', to: '/' }, { label: 'Вход' }]"
    />
    <section class="auth-card" aria-labelledby="login-title">
      <h1 id="login-title">Вход</h1>
      <p class="auth-intro">
        Войдите по номеру телефона, чтобы видеть бонусы и личные данные.
      </p>
      <form
        ref="formElement"
        class="auth-form"
        novalidate
        :aria-busy="pending"
        @submit.prevent="
          step === 'phone'
            ? submitPhone()
            : step === 'password'
              ? submitPassword()
              : submitCode()
        "
      >
        <fieldset :disabled="pending" class="auth-fields">
          <legend class="sr-only">
            {{
              step === "phone"
                ? "Телефон"
                : step === "password"
                  ? "Телефон и пароль"
                  : "Код из Telegram"
            }}
          </legend>
          <template v-if="step === 'phone'">
            <UiField
              v-model="phone"
              label="Телефон"
              name="phone"
              type="tel"
              autocomplete="tel"
              placeholder="+7 (999) 123-45-67"
              required
              maxlength="32"
              :error="errors.phone"
            />
            <p class="field__help">
              Аккаунты без пароля войдут по коду из Telegram (@prohook_app_bot).
            </p>
          </template>
          <template v-else-if="step === 'password'">
            <p class="auth-step-note">
              Телефон: <strong>{{ phone }}</strong
              >.
              <button type="button" class="text-link" @click="backToPhone">
                Изменить
              </button>
            </p>
            <UiField
              v-model="password"
              label="Пароль"
              name="password"
              type="password"
              autocomplete="current-password"
              placeholder="••••••••"
              required
              maxlength="128"
              :error="errors.password"
            />
          </template>
          <template v-else>
            <p class="auth-step-note">
              Код входа отправлен в чат бота <strong>@prohook_app_bot</strong>.
            </p>
            <UiField
              v-model="code"
              label="Код из Telegram"
              name="code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              placeholder="000000"
              required
              maxlength="6"
              :error="errors.code"
            />
            <p class="field__help">
              Не пришёл код?
              <button
                type="button"
                class="text-link"
                :disabled="pending || resendSeconds > 0"
                @click="resendCode"
              >
                {{
                  resendSeconds > 0
                    ? `Отправить ещё раз (через ${resendSeconds} с)`
                    : "Отправить ещё раз"
                }}
              </button>
            </p>
          </template>
        </fieldset>
        <p v-if="failure" role="alert" class="auth-failure">
          {{ failure }}
        </p>
        <div class="auth-actions">
          <UiButton type="submit" size="large" :loading="pending">{{
            pending
              ? "Проверяем…"
              : step === "phone"
                ? "Продолжить"
                : step === "password"
                  ? "Войти"
                  : "Подтвердить код"
          }}</UiButton>
          <NuxtLink to="/register" class="auth-switch"
            >Нет аккаунта? Зарегистрироваться</NuxtLink
          >
          <NuxtLink
            v-if="step === 'password'"
            :to="`/reset-password?redirect=${encodeURIComponent(target)}`"
            class="auth-switch"
            >Забыли пароль?</NuxtLink
          >
        </div>
      </form>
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
.auth-card h1 {
  font-size: clamp(36px, 4vw, 48px);
}
.auth-intro {
  margin: 16px 0 28px;
  color: var(--text-secondary);
  max-width: 40ch;
}
.auth-fields {
  display: grid;
  gap: 20px;
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.auth-step-note {
  margin: 0;
  color: var(--text-secondary);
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
