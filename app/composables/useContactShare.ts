import { ref } from "vue";
import type { OtpChannel } from "~~/shared/types/account";

/**
 * «Поделиться номером через Telegram»: сайт создаёт nonce и deep-link,
 * пользователь жмёт Start и кнопку «Поделиться номером» в боте, бот
 * передаёт контакт сайту, код уходит в чат, а этот браузер забирает
 * challengeId поллингом. Единый сценарий для входа и восстановления
 * пароля — телефон вручную вводить не нужно. Вместе с challengeId
 * приходят канал доставки и доступные каналы (для переключателя SMS).
 */
export function useContactShare() {
  const state = ref<"idle" | "waiting" | "ready" | "failed" | "expired">(
    "idle",
  );
  const deepLink = ref("");
  const nonceId = ref("");
  const challengeId = ref("");
  const failure = ref("");
  const channel = ref<OtpChannel>("telegram");
  const channels = ref<OtpChannel[]>(["telegram"]);
  const phoneMasked = ref("");
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let deadline = 0;

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = undefined;
  }
  onBeforeUnmount(stopPolling);

  async function start(purpose: "login" | "recover"): Promise<boolean> {
    stopPolling();
    failure.value = "";
    challengeId.value = "";
    try {
      const response = await $fetch<{
        nonceId: string;
        deepLink: string;
        expiresAt: number;
      }>("/api/auth/contact/start", {
        method: "POST",
        body: { purpose },
        retry: 0,
      });
      deepLink.value = response.deepLink;
      nonceId.value = response.nonceId;
      deadline = Math.min(
        response.expiresAt + 10_000,
        Date.now() + 16 * 60 * 1000,
      );
      state.value = "waiting";
      void poll();
      return true;
    } catch {
      failure.value = "Не удалось начать. Попробуйте позже.";
      state.value = "failed";
      return false;
    }
  }

  async function poll() {
    try {
      const response = await $fetch<{
        status: "pending" | "ready" | "failed" | "expired";
        challengeId?: string;
        message?: string;
        channel?: OtpChannel;
        channels?: OtpChannel[];
        phoneMasked?: string;
      }>("/api/auth/contact/status", {
        query: { id: nonceId.value },
        retry: 0,
      });
      if (response.status === "ready" && response.challengeId) {
        challengeId.value = response.challengeId;
        channel.value = response.channel ?? "telegram";
        channels.value = response.channels?.length
          ? response.channels
          : ["telegram"];
        phoneMasked.value = response.phoneMasked ?? "";
        state.value = "ready";
        return;
      }
      if (response.status === "failed") {
        failure.value = response.message ?? "Не получилось. Начните заново.";
        state.value = "failed";
        return;
      }
      if (response.status === "expired") {
        failure.value = response.message ?? "Время на подтверждение истекло.";
        state.value = "expired";
        return;
      }
    } catch {
      // Сетевая ошибка — продолжаем поллинг.
    }
    if (Date.now() < deadline) pollTimer = setTimeout(poll, 2000);
    else {
      failure.value = "Время на подтверждение истекло. Начните заново.";
      state.value = "expired";
    }
  }

  function reset() {
    stopPolling();
    state.value = "idle";
    nonceId.value = "";
    deepLink.value = "";
    challengeId.value = "";
    failure.value = "";
    channel.value = "telegram";
    channels.value = ["telegram"];
    phoneMasked.value = "";
  }

  return {
    state,
    deepLink,
    challengeId,
    failure,
    channel,
    channels,
    phoneMasked,
    start,
    reset,
  };
}
