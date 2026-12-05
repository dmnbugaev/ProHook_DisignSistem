<script setup lang="ts">
import type {
  LoyaltyHistoryItem,
  LoyaltyHistoryResponse,
  LoyaltyResponse,
} from "~~/shared/types/account";
import { pluralBonus } from "~~/shared/utils/account";

/**
 * Гемифицированная карта клуба «Лоя» в личном кабинете: баланс с анимацией,
 * личный кешбэк с прогрессом до следующей ступени, лестница статусов,
 * сгорание баллов, условия программы и мини-история операций.
 * Суммы трат не показываем (client-safe, ADR 0006 «Лои») — только проценты,
 * прогресс-бары и публичные пороги статусов.
 */
const props = defineProps<{ loyalty: LoyaltyResponse }>();

/** Ступени клуба — публичные константы программы (сид «Лои»). */
const TIERS = [
  { key: "friend", name: "Друг", hint: "стартовый статус" },
  { key: "insider", name: "Свой", hint: "от 10 000 ₽ покупок в месяц" },
  { key: "boss", name: "Босс", hint: "от 20 000 ₽ покупок в месяц" },
] as const;

const balance = computed(() => props.loyalty.balance ?? 0);
const blocked = computed(() => props.loyalty.memberStatus === "blocked");
const tierName = computed(
  () =>
    props.loyalty.loyaltyLevel ??
    TIERS.find((tier) => tier.key === props.loyalty.tierKey)?.name ??
    "",
);
const currentTierIndex = computed(() => {
  const byKey = TIERS.findIndex((tier) => tier.key === props.loyalty.tierKey);
  if (byKey >= 0) return byKey;
  const byName = TIERS.findIndex((tier) => tier.name === tierName.value);
  return byName >= 0 ? byName : 0;
});
const nextTier = computed(() => TIERS[currentTierIndex.value + 1] ?? null);

const cashbackPercent = computed(() => props.loyalty.cashbackPercent ?? null);
const nextStepProgress = computed(() => props.loyalty.nextStepProgress ?? null);
const progressPercent = computed(() =>
  nextStepProgress.value === null
    ? 0
    : Math.round(nextStepProgress.value * 100),
);
const cashbackHint = computed(() => {
  if (nextStepProgress.value === null)
    return "Максимальный кешбэк достигнут — вы на вершине!";
  return `Ещё немного покупок в этом месяце — и кешбэк вырастет до ${(cashbackPercent.value ?? 0) + 1}%`;
});
const tierHint = computed(() => {
  if (!nextTier.value) return "Высший статус клуба — так держать!";
  return `Следующий статус — «${nextTier.value.name}»: ${nextTier.value.hint}.`;
});

const expiring = computed(() => props.loyalty.expiring ?? null);
const expiringDate = computed(() => formatDayMonth(expiring.value?.expiresAt));

/* Анимация баланса: SSR отдаёт финальное число, на клиенте оно «набегает»
   от нуля. При prefers-reduced-motion анимация отключена. */
const displayBalance = ref(balance.value);
let balanceRaf = 0;
const barWidth = ref(0);

onMounted(() => {
  const reduceMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const target = balance.value;
  if (!reduceMotion && target > 0) {
    const duration = 900;
    const started = performance.now();
    displayBalance.value = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      displayBalance.value = Math.round(target * eased);
      if (t < 1) balanceRaf = requestAnimationFrame(tick);
    };
    balanceRaf = requestAnimationFrame(tick);
  }
  // Ширину прогресс-бара выставляем после монтирования — сработает
  // CSS-transition заливки.
  requestAnimationFrame(() => {
    barWidth.value = progressPercent.value;
  });
});
onBeforeUnmount(() => cancelAnimationFrame(balanceRaf));

/* Мини-история операций: подгружается лениво после основной карты;
   при сбое блок просто не показываем — это необязательная часть. */
const history = ref<LoyaltyHistoryItem[] | null>(null);
onMounted(async () => {
  try {
    const response = await $fetch<LoyaltyHistoryResponse>(
      "/api/account/loyalty-history",
      { retry: 0 },
    );
    if (response.status === "ok") history.value = response.items ?? [];
  } catch {
    history.value = null;
  }
});

const HISTORY_LABELS: Record<string, string> = {
  accrual: "Начисление за покупку",
  redemption: "Оплата баллами",
  refund: "Возврат баллов",
  expire: "Сгорание баллов",
  adjustment: "Корректировка",
  import_opening: "Перенос баланса",
};

function historyLabel(item: LoyaltyHistoryItem): string {
  return HISTORY_LABELS[item.entryType] ?? "Операция с баллами";
}

function signedPoints(points: number): string {
  return points > 0 ? `+${points}` : `${points}`;
}

function formatDayMonth(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
  }).format(date);
}
</script>

<template>
  <div class="loyalty-card">
    <div class="loyalty-hero">
      <div>
        <p class="account-bonus loyalty-balance">
          {{ displayBalance }}
          <span>{{ pluralBonus(balance) }}</span>
        </p>
        <p class="loyalty-hero__caption">1 бонус = 1 ₽ скидки на кассе</p>
      </div>
      <span v-if="tierName" class="loyalty-tier-badge">{{ tierName }}</span>
    </div>

    <p v-if="blocked" class="loyalty-blocked" role="note">
      Бонусная карта заблокирована. Обратитесь в магазин ПроХук — сотрудники
      помогут восстановить доступ к бонусам.
    </p>

    <template v-else>
      <div class="loyalty-grid">
        <section
          v-if="cashbackPercent !== null"
          class="loyalty-widget"
          aria-label="Личный кешбэк"
        >
          <p class="loyalty-widget__title">Личный кешбэк</p>
          <p class="loyalty-cashback">{{ cashbackPercent }}<span>%</span></p>
          <div
            v-if="nextStepProgress !== null"
            class="loyalty-progress"
            role="progressbar"
            :aria-valuenow="progressPercent"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-label="`Прогресс до кешбэка ${cashbackPercent + 1}%`"
          >
            <div
              class="loyalty-progress__fill"
              :style="{ width: `${barWidth}%` }"
            />
          </div>
          <p class="loyalty-widget__hint">{{ cashbackHint }}</p>
        </section>

        <section class="loyalty-widget" aria-label="Статус в клубе">
          <p class="loyalty-widget__title">Статус в клубе</p>
          <ol class="loyalty-ladder">
            <li
              v-for="(tier, index) in TIERS"
              :key="tier.key"
              class="loyalty-ladder__step"
              :class="{
                'loyalty-ladder__step--done': index < currentTierIndex,
                'loyalty-ladder__step--current': index === currentTierIndex,
              }"
            >
              <span class="loyalty-ladder__dot" aria-hidden="true">
                {{ index < currentTierIndex ? "✓" : index + 1 }}
              </span>
              <span class="loyalty-ladder__name">{{ tier.name }}</span>
              <span class="loyalty-ladder__hint">{{ tier.hint }}</span>
            </li>
          </ol>
          <p class="loyalty-widget__hint">{{ tierHint }}</p>
        </section>
      </div>

      <p v-if="expiring" class="loyalty-expiry" role="note">
        <strong
          >Сгорят {{ expiring.points }}
          {{ pluralBonus(expiring.points) }}</strong
        >
        <template v-if="expiringDate">
          — успейте потратить до {{ expiringDate }}</template
        >. Бонусы действуют ограниченное время.
      </p>
    </template>

    <dl v-if="loyalty.program" class="loyalty-terms">
      <div>
        <dt>Начисление</dt>
        <dd>{{ loyalty.program.earnRateRoublesToPoint }} ₽ = 1 бонус</dd>
      </div>
      <div>
        <dt>Списание</dt>
        <dd>
          {{ loyalty.program.spendRatePointsToRouble }}
          {{ pluralBonus(loyalty.program.spendRatePointsToRouble) }} = 1 ₽
        </dd>
      </div>
      <div>
        <dt>Оплата баллами</dt>
        <dd>до {{ loyalty.program.maxPaidRatePercents }}% покупки</dd>
      </div>
    </dl>

    <section
      v-if="history && history.length > 0"
      class="loyalty-history"
      aria-label="История баллов"
    >
      <p class="loyalty-widget__title">История баллов</p>
      <ul>
        <li v-for="item in history" :key="item.id">
          <span class="loyalty-history__label">{{ historyLabel(item) }}</span>
          <span class="loyalty-history__date">{{
            formatDayMonth(item.createdAt)
          }}</span>
          <span
            class="loyalty-history__points"
            :class="{ 'loyalty-history__points--plus': item.points > 0 }"
            >{{ signedPoints(item.points) }}</span
          >
        </li>
      </ul>
    </section>

    <p class="loyalty-note">
      Начисление и списание выполняются на кассе магазинов ПроХук — сайт бонусы
      дистанционно не списывает.
    </p>
  </div>
</template>

<style scoped>
.loyalty-card {
  display: grid;
  gap: 20px;
}
/* Hero: фирменный жёлтый бандаж с балансом и бейджем статуса. */
.loyalty-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: clamp(20px, 3vw, 32px);
  border: 1px solid var(--ink);
  border-radius: var(--radius-card);
  background: var(--accent);
  box-shadow: 4px 4px 0 var(--ink);
}
.loyalty-balance {
  font-size: clamp(44px, 6vw, 72px);
  font-weight: var(--weight-extrabold);
  letter-spacing: -0.03em;
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
}
.loyalty-balance span {
  font-size: 0.42em;
  font-weight: var(--weight-bold);
}
.loyalty-hero__caption {
  margin-top: 8px;
  font-size: var(--font-caption);
  font-weight: var(--weight-medium);
}
.loyalty-tier-badge {
  padding: var(--space-2) var(--space-4);
  border-radius: 999px;
  background: var(--ink);
  color: var(--accent);
  font-size: 15px;
  font-weight: var(--weight-bold);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.loyalty-blocked {
  padding: 12px 16px;
  border: 1px solid var(--ink);
  border-radius: var(--radius-control);
  background: var(--background);
  font-weight: var(--weight-medium);
}
.loyalty-grid {
  display: grid;
  gap: 16px;
  grid-template-columns: 1fr;
}
@media (min-width: 768px) {
  .loyalty-grid {
    grid-template-columns: 1fr 1fr;
  }
}
.loyalty-widget {
  padding: 20px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-card);
  background: var(--background);
}
.loyalty-widget__title {
  font-size: 13px;
  font-weight: var(--weight-semibold);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-secondary);
  margin-bottom: 12px;
}
.loyalty-cashback {
  font-size: clamp(36px, 4vw, 52px);
  font-weight: var(--weight-extrabold);
  letter-spacing: -0.03em;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.loyalty-cashback span {
  font-size: 0.55em;
  font-weight: var(--weight-bold);
}
.loyalty-progress {
  margin-top: 14px;
  height: 10px;
  border: 1px solid var(--ink);
  border-radius: 999px;
  background: var(--surface-subtle);
  overflow: hidden;
}
.loyalty-progress__fill {
  height: 100%;
  background: var(--ink);
  border-radius: 999px;
  transition: width 700ms ease-out;
}
.loyalty-widget__hint {
  margin-top: 12px;
  font-size: var(--font-caption);
  color: var(--text-secondary);
}
.loyalty-ladder {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
}
.loyalty-ladder__step {
  display: grid;
  grid-template-columns: 28px 1fr;
  grid-template-areas:
    "dot name"
    "dot hint";
  column-gap: 12px;
  align-items: center;
  color: var(--text-secondary);
}
.loyalty-ladder__dot {
  grid-area: dot;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--separator);
  border-radius: 50%;
  background: var(--surface-subtle);
  font-size: 13px;
  font-weight: var(--weight-bold);
}
.loyalty-ladder__name {
  grid-area: name;
  font-weight: var(--weight-semibold);
  color: var(--text-secondary);
}
.loyalty-ladder__hint {
  grid-area: hint;
  font-size: 12px;
}
.loyalty-ladder__step--done .loyalty-ladder__dot {
  border-color: var(--ink);
  background: var(--ink);
  color: var(--background);
}
.loyalty-ladder__step--done .loyalty-ladder__name {
  color: var(--ink);
}
.loyalty-ladder__step--current .loyalty-ladder__dot {
  border-color: var(--ink);
  background: var(--accent);
  color: var(--ink);
  box-shadow: 2px 2px 0 var(--ink);
}
.loyalty-ladder__step--current .loyalty-ladder__name {
  color: var(--ink);
  font-weight: var(--weight-bold);
}
.loyalty-expiry {
  padding: 12px 16px;
  border: 1px solid var(--ink);
  border-radius: var(--radius-control);
  background: var(--accent);
  font-size: 15px;
}
.loyalty-terms {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px 24px;
  margin: 0;
  padding: 16px 20px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-card);
  background: var(--background);
}
.loyalty-terms dt {
  font-size: var(--font-caption);
  color: var(--text-secondary);
  margin-bottom: 4px;
}
.loyalty-terms dd {
  margin: 0;
  font-size: 15px;
  font-weight: var(--weight-semibold);
}
.loyalty-history ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
}
.loyalty-history li {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--separator);
}
.loyalty-history li:first-child {
  border-top: 0;
  padding-top: 0;
}
.loyalty-history__label {
  flex: 1;
  min-width: 0;
}
.loyalty-history__date {
  font-size: var(--font-caption);
  color: var(--text-secondary);
  white-space: nowrap;
}
.loyalty-history__points {
  font-weight: var(--weight-bold);
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}
.loyalty-history__points--plus {
  color: var(--ink);
}
.loyalty-note {
  font-size: var(--font-caption);
  color: var(--text-secondary);
  max-width: 60ch;
}
@media (prefers-reduced-motion: reduce) {
  .loyalty-progress__fill {
    transition: none;
  }
}
</style>
