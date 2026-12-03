<script setup lang="ts">
import type { Category } from "~~/shared/types/category";

/*
 * Курируемый набор владельца: ровно шесть направлений с фотографиями из
 * его архива (public/find-your — портретные снимки на белом фоне, порядок
 * как в задании). Слуги берём только из снимка каталога: карточка без
 * совпадения в meta не рендерится, чтобы ссылка никогда не вела на
 * несуществующую категорию (неизвестная категория = настоящий 404).
 */
const FIND_YOUR_CARDS = [
  {
    aliases: ["жевательный табак"],
    image: "/find-your/chew.jpg",
    imageWidth: 853,
    imageHeight: 1280,
  },
  {
    aliases: ["одноразовые электронные сигареты", "одноразовые эс"],
    image: "/find-your/disposable.jpg",
    imageWidth: 719,
    imageHeight: 1280,
  },
  {
    aliases: ["жидкости"],
    image: "/find-your/liquids.jpg",
    imageWidth: 719,
    imageHeight: 1280,
  },
  {
    aliases: ["табак для кальяна"],
    image: "/find-your/hookah-tobacco.jpg",
    imageWidth: 853,
    imageHeight: 1280,
  },
  {
    aliases: ["кальяны"],
    image: "/find-your/hookahs.jpg",
    imageWidth: 719,
    imageHeight: 1280,
  },
  {
    aliases: ["ароматизаторы"],
    image: "/find-your/aroma.jpg",
    imageWidth: 853,
    imageHeight: 1280,
  },
];

const props = defineProps<{ categories: Category[] }>();

const curatedCards = computed(() => {
  const named = props.categories.map((category) => ({
    category,
    name: category.name.trim().toLowerCase(),
  }));
  return FIND_YOUR_CARDS.flatMap((card) => {
    const match = named.find(({ name }) =>
      card.aliases.some((alias) => name === alias || name.includes(alias)),
    );
    return match ? [{ ...card, category: match.category }] : [];
  });
});
</script>
<template>
  <UiContainer v-if="curatedCards.length > 0" as="section" class="section"
    ><div class="section-heading">
      <h2>Найдите своё.</h2>
      <p>От большого к деталям. <br />Выберите направление.</p>
    </div>
    <div class="category-grid">
      <div
        v-for="(card, index) in curatedCards"
        :key="card.category.id"
        data-reveal
        :style="{ '--reveal-step': index % 3 }"
      >
        <CategoryCard
          :category="card.category"
          :index="index"
          :image="card.image"
          :image-width="card.imageWidth"
          :image-height="card.imageHeight"
        />
      </div></div
  ></UiContainer>
</template>
