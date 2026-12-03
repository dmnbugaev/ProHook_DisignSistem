<script setup lang="ts">
import type { OtpChannel, SessionUser } from "~~/shared/types/account";
import { validateLogin } from "~~/shared/utils/account";

usePageSeo("Вход", "Личный кабинет ПроХук: бонусы и личные данные.");

type Step = "phone" | "password" | "channel" | "code" | "contact";
const step = ref<Step>("phone");
const {
  state: contactState,
  deepLink: contactLink,
  challengeId: contactChallenge,
  failure: contactFailure,
  channel: contactChannel,
  channels: contactChannels,
  phoneMasked: contactPhoneMasked,
  start: contactStart,
  reset: contactReset,
} = useContactShare();
const phone = ref("");
const password = ref("");
const code = ref("");
const challengeId = ref("");
const errors = ref<Record<string, string>>({});
const failure = ref("");
const pending = ref(false);
const formElement = ref<HTMLFormElement>();
const route = useRoute();
// Канал доставки кода и доступные аккаунту каналы (Telegram по умолчанию).
const otpChannel = ref<OtpChannel>("telegram");
const otpChannels = ref<OtpChannel[]>(["telegram"]);
const phoneMasked = ref("");
const target = computed(() => {
  const redirect =
    typeof route.query.redirect === "string" ? route.query.redirect : "";
  return redirect.startsWith("/") && !redirect.startsWith("//")
    ? redirect
    : "/account";
});

async function finishLogin(user: SessionUser) {
  setSessionUser(user);
  // Только технический факт успешного входа: без телефона, имени и
  // иных персональных данных.
  trackEvent("account_login_success");
  await afterAuthNavigate(target.value);
}

interface LoginResponse {
  status: "ok" | "code_required" | "2fa_required";
  user?: SessionUser;
  challengeId?: string;
  delivered?: boolean;
  fatal?: boolean;
  channel?: OtpChannel;
  channels?: OtpChannel[];
  phoneMasked?: string;
  message?: string;
}

/** Запоминаем канал/каналы из ответа и показываем сбой доставки. */
function applyDelivery(response: LoginResponse) {
  if (response.channel) otpChannel.value = response.channel;
  if (response.channels?.length) otpChannels.value = response.channels;
  if (response.phoneMasked) phoneMasked.value = response.phoneMasked;
  if (response.delivered === false)
    failure.value =
      response.message ??
      (otpChannel.value === "sms"
        ? "Не удалось отправить SMS. Проверьте номер и попробуйте ещё раз."
        : "Не удалось отправить код. Проверьте чат с ботом и отправьте ещё раз.");
}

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

// Шаг 1: телефон → пароль, выбор канала или код.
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
    const mode = await $fetch<{
      mode: "password" | "code";
      channels?: OtpChannel[];
      phoneMasked?: string;
    }>("/api/auth/login/identify", {
      method: "POST",
      body: { phone: phone.value.trim() },
      retry: 0,
    });
    if (mode.mode === "code") {
      if (mode.channels && mode.channels.length > 1) {
        // Доступно несколько каналов — пользователь выбирает способ
        // до первой отправки.
        otpChannels.value = mode.channels;
        phoneMasked.value = mode.phoneMasked ?? "";
        step.value = "channel";
        return;
      }
      if (mode.channels?.length === 1) otpChannels.value = mode.channels;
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

// Шаг 2а: кодовый вход (passwordless) и шаг 2б: пароль → 2FA. Канал
// необязателен: сервер доставляет выбранным, а по умолчанию — Telegram.
// Без guard по pending: submitPhone вызывает это с уже поднятым pending.
async function requestCode(channel?: OtpChannel) {
  failure.value = "";
  pending.value = true;
  try {
    const response = await callApi("/api/auth/login", {
      phone: phone.value.trim(),
      ...(channel ? { channel } : {}),
    });
    if (
      response.status === "code_required" ||
      response.status === "2fa_required"
    ) {
      challengeId.value = response.challengeId ?? "";
      step.value = "code";
      startResendTimer();
      applyDelivery(response);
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
      applyDelivery(response);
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

// Шаг 2в: вход через Telegram (шаринг номера) — код без ввода телефона.
async function startTelegramLogin() {
  if (contactState.value === "waiting") return;
  const started = await contactStart("login");
  if (started) step.value = "contact";
}

watch(contactState, (value) => {
  if (value === "ready") {
    challengeId.value = contactChallenge.value;
    otpChannel.value = contactChannel.value;
    otpChannels.value = contactChannels.value;
    phoneMasked.value = contactPhoneMasked.value;
    step.value = "code";
    startResendTimer();
    contactReset();
  } else if (value === "expired") {
    failure.value = contactFailure.value;
    backToPhone();
  } else if (value === "failed") {
    // Отказ бота показываем на месте (nonce уже закрыт) — пользователь
    // жмёт «Назад» и пробует другой способ.
    failure.value = contactFailure.value;
    contactReset();
  }
});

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
  if (pending.value || step.value !== "code") return;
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

// Повторная отправка; с параметром — смена канала (прежний код сервер
// аннулирует, challengeId меняется — обновляем).
async function resendCode(channel?: OtpChannel) {
  if (pending.value || resendSeconds.value > 0) return;
  failure.value = "";
  pending.value = true;
  try {
    const response = await $fetch<{
      challengeId: string;
      delivered: boolean;
      fatal: boolean;
      channel: OtpChannel;
      switched: boolean;
      message?: string;
    }>("/api/auth/login/resend", {
      method: "POST",
      body: {
        challengeId: challengeId.value,
        ...(channel ? { channel } : {}),
      },
      retry: 0,
    });
    challengeId.value = response.challengeId;
    otpChannel.value = response.channel;
    startResendTimer();
    if (response.delivered === false)
      failure.value =
        response.message ?? "Не удалось отправить код. Попробуйте ещё раз.";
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
  contactReset();
  step.value = "phone";
  password.value = "";
  code.value = "";
  challengeId.value = "";
  errors.value = {};
  failure.value = "";
  otpChannel.value = "telegram";
  otpChannels.value = ["telegram"];
  phoneMasked.value = "";
}
</script>

<template>
  <UiContainer class="page-shell auth-page">
    <UiBreadcrumbs
      :items="[{ label: 'Главная', to: '/' }, { label: 'Вход' }]"
    />
    <section class="auth-card" aria-labelledby="login-title">
      <h1 id="login-title">Вход</h1>
      <p class="auth-intro">Бонусы, резервы и личные данные.</p>

      <form
        v-if="step !== 'contact'"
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
                  : step === "channel"
                    ? "Способ получения кода"
                    : "Код подтверждения"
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
          </template>
          <template v-else-if="step === 'password'">
            <p class="auth-step-note">
              {{ phone }} ·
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
          <template v-else-if="step === 'channel'">
            <p class="auth-step-note">
              Куда отправить код входа? Способ можно сменить позже.
            </p>
            <OtpChannelChoice
              :channels="otpChannels"
              :phone-masked="phoneMasked"
              :pending="pending"
              @select="requestCode"
            />
          </template>
          <template v-else>
            <OtpChannelPanel
              :channel="otpChannel"
              :channels="otpChannels"
              :phone-masked="phoneMasked"
              :seconds="resendSeconds"
              :pending="pending"
              @resend="resendCode()"
              @switch="resendCode"
            />
            <UiField
              v-model="code"
              :label="otpChannel === 'sms' ? 'Код из SMS' : 'Код из Telegram'"
              name="code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              placeholder="000000"
              required
              maxlength="6"
              :error="errors.code"
            />
          </template>
        </fieldset>
        <p v-if="failure" role="alert" class="auth-failure">
          {{ failure }}
        </p>
        <div
          class="auth-actions"
          :class="{ 'auth-actions--stack': step === 'phone' }"
        >
          <template v-if="step === 'phone'">
            <UiButton type="submit" size="large" :loading="pending">{{
              pending ? "Проверяем…" : "Продолжить"
            }}</UiButton>
            <p class="auth-or"><span>или</span></p>
            <UiButton
              variant="secondary"
              size="large"
              class="auth-telegram"
              @click.prevent="startTelegramLogin"
              >Войти через Telegram</UiButton
            >
            <p class="auth-switch auth-links">
              <NuxtLink to="/register">Регистрация</NuxtLink>
              <span aria-hidden="true">·</span>
              <NuxtLink
                :to="`/reset-password?redirect=${encodeURIComponent(target)}`"
                >Забыли пароль?</NuxtLink
              >
            </p>
          </template>
          <template v-else>
            <UiButton
              v-if="step !== 'channel'"
              type="submit"
              size="large"
              :loading="pending"
              >{{
                pending
                  ? "Проверяем…"
                  : step === "password"
                    ? "Войти"
                    : "Подтвердить код"
              }}</UiButton
            >
            <UiButton
              v-else
              variant="secondary"
              size="large"
              @click="backToPhone"
              >Назад</UiButton
            >
            <p v-if="step === 'password'" class="auth-switch auth-links">
              <NuxtLink
                :to="`/reset-password?redirect=${encodeURIComponent(target)}`"
                >Забыли пароль?</NuxtLink
              >
            </p>
          </template>
        </div>
      </form>

      <div v-else class="auth-form" aria-live="polite">
        <p class="auth-step-note">
          Нажмите «Поделиться номером» в открывшемся чате — код входа придёт
          туда же.
        </p>
        <div class="auth-actions auth-actions--stack">
          <a
            class="button button--large"
            :href="contactLink"
            target="_blank"
            rel="noopener"
            >Открыть Telegram</a
          >
          <UiButton variant="secondary" @click="backToPhone">Назад</UiButton>
        </div>
        <p v-if="failure" role="alert" class="auth-failure">
          {{ failure }}
        </p>
        <p class="caption auth-waiting" role="status">
          {{ contactState === "waiting" ? "Ждём подтверждения…" : "" }}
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
.auth-card h1 {
  font-size: clamp(36px, 4vw, 48px);
}
.auth-intro {
  margin: 12px 0 24px;
  color: var(--text-secondary);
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
  margin-top: 16px;
  color: var(--ink);
  font-weight: var(--weight-medium);
}
.auth-actions {
  margin-top: 24px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px 24px;
}
.auth-actions--stack {
  display: grid;
}
.auth-actions--stack .button {
  width: 100%;
}
.auth-or {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-caption);
}
.auth-or::before,
.auth-or::after {
  content: "";
  flex: 1;
  border-top: 1px solid var(--separator);
}
.auth-switch {
  font-size: var(--font-caption);
}
.auth-links {
  display: flex;
  gap: 8px;
  margin: 0;
}
.auth-links a {
  text-decoration: underline;
}
.auth-waiting {
  min-height: 1.2em;
  margin-top: 16px;
}
@media (max-width: 479px) {
  .auth-actions--stack > .button {
    width: 100%;
  }
  .auth-links {
    justify-content: center;
    min-height: 44px;
  }
}
</style>
