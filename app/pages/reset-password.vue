<script setup lang="ts">
import type { SessionUser } from "~~/shared/types/account";
import { passwordConfirmError, passwordError } from "~~/shared/utils/account";

usePageSeo(
  "Восстановление пароля",
  "Сброс пароля по коду из Telegram. Код приходит только в привязанный чат @prohook_app_bot.",
);

// Восстановление пароля по коду из привязанного Telegram (решение
// владельца 30.11.2026): привязывать Telegram отсюда нельзя — чат не
// доказывает владение номером. После сброса 2FA включается автоматически.
type Step = "phone" | "confirm";
const step = ref<Step>("phone");
const phone = ref("");
const code = ref("");
const password = ref("");
const passwordConfirm = ref("");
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

// Шаг 1: телефон → код уходит в привязанный чат.
async function submitPhone() {
  if (pending.value) return;
  failure.value = "";
  errors.value = /^\+?[\d\s()-]{10,}$/.test(phone.value.trim())
    ? {}
    : { phone: "Укажите телефон в формате +7 (999) 123-45-67." };
  if (Object.keys(errors.value).length) {
    await nextTick();
    formElement.value
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
    return;
  }
  pending.value = true;
  try {
    const response = await $fetch<{
      challengeId: string;
      delivered: boolean;
      fatal: boolean;
    }>("/api/auth/reset/start", {
      method: "POST",
      body: { phone: phone.value.trim() },
      retry: 0,
    });
    challengeId.value = response.challengeId;
    step.value = "confirm";
    if (response.delivered === false)
      failure.value =
        "Не удалось отправить код. Убедитесь, что у вас открыт чат с ботом @prohook_app_bot, и попробуйте ещё раз.";
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value =
      response.statusCode === 429
        ? "Слишком много попыток. Попробуйте через 15 минут."
        : (response.data?.data?.message ??
          "Не удалось отправить код. Попробуйте позже.");
  } finally {
    pending.value = false;
  }
}

// Шаг 2: код + новый пароль.
async function submitConfirm() {
  if (pending.value) return;
  failure.value = "";
  const fieldErrors: Record<string, string> = {};
  if (!/^\d{6}$/.test(code.value.trim()))
    fieldErrors.code = "Код — шесть цифр.";
  const policyError = passwordError(password.value);
  if (policyError) fieldErrors.password = policyError;
  const confirmError = passwordConfirmError(
    password.value,
    passwordConfirm.value,
  );
  if (!policyError && confirmError) fieldErrors.passwordConfirm = confirmError;
  errors.value = fieldErrors;
  if (Object.keys(fieldErrors).length) {
    await nextTick();
    formElement.value
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
    return;
  }
  pending.value = true;
  try {
    const response = await $fetch<{ status: string; user: SessionUser }>(
      "/api/auth/reset/confirm",
      {
        method: "POST",
        body: {
          challengeId: challengeId.value,
          code: code.value.trim(),
          password: password.value,
          passwordConfirm: passwordConfirm.value,
        },
        retry: 0,
      },
    );
    setSessionUser(response.user);
    trackEvent("account_login_success");
    await afterAuthNavigate(target.value);
  } catch (error) {
    const response = error as {
      statusCode?: number;
      data?: { data?: { errors?: Record<string, string>; message?: string } };
    };
    if (response.statusCode === 422 && response.data?.data?.errors)
      errors.value = response.data.data.errors;
    failure.value =
      response.statusCode === 429
        ? "Слишком много попыток. Попробуйте через 15 минут."
        : (response.data?.data?.message ?? "Не удалось сменить пароль.");
  } finally {
    pending.value = false;
  }
}

function backToPhone() {
  step.value = "phone";
  code.value = "";
  password.value = "";
  passwordConfirm.value = "";
  challengeId.value = "";
  errors.value = {};
  failure.value = "";
}
</script>

<template>
  <UiContainer class="page-shell auth-page">
    <UiBreadcrumbs
      :items="[
        { label: 'Главная', to: '/' },
        { label: 'Восстановление пароля' },
      ]"
    />
    <section class="auth-card" aria-labelledby="reset-title">
      <h1 id="reset-title">Восстановление пароля</h1>
      <p class="auth-intro">
        Код сброса приходит в Telegram — в чат бота
        <strong>@prohook_app_bot</strong>, привязанный к вашему аккаунту.
      </p>
      <form
        ref="formElement"
        class="auth-form"
        novalidate
        :aria-busy="pending"
        @submit.prevent="step === 'phone' ? submitPhone() : submitConfirm()"
      >
        <fieldset :disabled="pending" class="auth-fields">
          <legend class="sr-only">
            {{ step === "phone" ? "Телефон" : "Код и новый пароль" }}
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
              Telegram не привязан? Восстановить доступ можно только в магазине
              ПроХук.
            </p>
          </template>
          <template v-else>
            <p class="auth-step-note">
              Телефон: <strong>{{ phone }}</strong
              >.
              <button type="button" class="text-link" @click="backToPhone">
                Изменить
              </button>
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
            <UiField
              v-model="password"
              label="Новый пароль"
              name="password"
              type="password"
              autocomplete="new-password"
              placeholder="Минимум 8 символов"
              required
              maxlength="128"
              :error="errors.password"
            />
            <UiField
              v-model="passwordConfirm"
              label="Подтверждение пароля"
              name="passwordConfirm"
              type="password"
              autocomplete="new-password"
              placeholder="Повторите пароль"
              required
              maxlength="128"
              :error="errors.passwordConfirm"
            />
            <p class="field__help">
              После смены пароля все прежние входы будут разлогинены, а код
              подтверждения при входе включится автоматически.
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
                ? "Отправить код"
                : "Сменить пароль"
          }}</UiButton>
          <NuxtLink to="/login" class="auth-switch"
            >Вернуться ко входу</NuxtLink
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
