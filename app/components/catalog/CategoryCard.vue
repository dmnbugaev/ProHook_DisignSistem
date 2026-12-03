<script setup lang="ts">
import type { Category } from "~~/shared/types/category";
defineProps<{
  category: Category;
  index: number;
  image: string;
  imageWidth: number;
  imageHeight: number;
}>();
</script>
<template>
  <NuxtLink :to="`/catalog/${category.slug}`" class="category-card">
    <span class="category-card__number caption">0{{ index + 1 }} /</span>
    <!-- Фото владельца из public/find-your: белые поля снимка сливаются
         с карточкой, товар виден целиком. -->
    <img
      :src="image"
      alt=""
      :width="imageWidth"
      :height="imageHeight"
      loading="lazy"
    />
    <div>
      <h3>{{ category.name }}</h3>
      <UiArrow />
    </div>
    <p v-if="category.description" class="category-card__description caption">
      {{ category.description }}
    </p>
  </NuxtLink>
</template>
