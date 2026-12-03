/**
 * Рендерер снегопада: один фиксированный canvas на страницу, три слоя
 * глубины (дальний — мелкий и медленный, средний — разная скорость и
 * покачивание, передний — редкие крупные полупрозрачные). Движение
 * считается по времени между кадрами — скорость не зависит от частоты
 * экрана; в скрытой вкладке отрисовка останавливается, при возврате дельта
 * клампится. Создание ленивое (плагин вызывает только в сезоне), destroy
 * снимает canvas и все обработчики.
 */
import type { SnowfallSettings } from "./config";

/** Слои конфига по индексам: 0 — дальний, 1 — средний, 2 — передний. */
const LAYER_KEYS = ["far", "mid", "front"] as const;
const LAYER_INDICES = [0, 1, 2] as const;
type LayerIndex = (typeof LAYER_INDICES)[number];

interface Flake {
  layer: LayerIndex;
  /** Базовая координата: покачивание добавляется при отрисовке. */
  x0: number;
  y: number;
  size: number;
  speed: number;
  alpha: number;
  /** Фазы покачивания и пульсации — разнобой исключает синхронное падение. */
  phase: number;
  swayAmp: number;
  swayFreq: number;
  drift: number;
  angle: number;
  spin: number;
  /** Мягкая пульсация прозрачности — только у среднего и переднего слоёв. */
  pulse: boolean;
  sprite: number;
}

export interface SnowfallHandle {
  start(): void;
  destroy(): void;
}

const randBetween = (min: number, max: number) =>
  min + Math.random() * (max - min);

// Диапазоны конфига — кортежи из двух чисел, доступ по индексам 0/1
// безопасен (noUncheckedIndexedAccess добавляет undefined ко всем
// индексным доступам — снимаем локально и осознанно).
const randRange = (range: readonly [number, number]) =>
  randBetween(range[0]!, range[1]!);

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`снежинка не загрузилась: ${url}`));
    image.src = url;
  });
}

export async function createSnowfall(
  config: SnowfallSettings,
): Promise<SnowfallHandle> {
  // Ассеты уже готовые снежинки: альфа и натуральная светотень запечены
  // при подготовке (скрипт подготовки в истории задачи), на клиенте —
  // только загрузка и отрисовка.
  const images = await Promise.all(config.images.map(loadImage));
  let sprites: HTMLImageElement[] = images;

  // Страховка от дублей при горячей перезагрузке плагина в dev.
  document
    .querySelectorAll("canvas[data-snowfall]")
    .forEach((stale) => stale.remove());

  const canvas = document.createElement("canvas");
  canvas.dataset.snowfall = "";
  // Декоративный слой: вне дерева скринридеров, без кликов, выделения и
  // полос прокрутки (fixed inset-0 не выходит за вьюпорт).
  canvas.setAttribute("aria-hidden", "true");
  const style = canvas.style;
  style.position = "fixed";
  style.inset = "0";
  style.width = "100%";
  style.height = "100%";
  style.pointerEvents = "none";
  style.userSelect = "none";
  style.zIndex = String(config.zIndex);
  document.body.appendChild(canvas);

  const rawContext = canvas.getContext("2d");
  if (!rawContext) {
    canvas.remove();
    throw new Error("canvas 2d недоступен");
  }
  // Явная аннотация: после проверки замыкания используют непустой тип.
  const context: CanvasRenderingContext2D = rawContext;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let rawDpr = 1;
  let flakes: Flake[] = [];
  let started = false;
  let running = false;
  let raf = 0;
  let elapsed = 0;
  let last = 0;

  const isMobile = () => width <= config.mobileMaxWidth;

  function measure() {
    // Единственная правда о видимой области — размер самого холста:
    // fixed-элемент с width/height 100% браузер раскладывает по фактическому
    // вьюпорту. window.innerWidth/innerHeight во встроенных окнах и панелях
    // могут сообщать не ту высоту — тогда снег «живёт» не на всём экране.
    width = canvas.clientWidth || window.innerWidth || 320;
    height = canvas.clientHeight || window.innerHeight || 480;
    rawDpr = window.devicePixelRatio || 1;
    dpr = Math.min(rawDpr, config.dprCap);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    // Диагностика окружения: какой размер слой реально занял.
    canvas.dataset.snowfallSize = `${width}x${height}`;
  }

  /** Профиль слоя: в конфиге ровно три слоя, индекс ограничен типом LayerIndex. */
  function layerProfile(layer: LayerIndex) {
    return config.layers[layer]!;
  }

  function targetCount(layer: LayerIndex): number {
    const areaMpx = (width * height) / 1_000_000;
    const key = LAYER_KEYS[layer];
    const density = config.densityPerMegapixel[key];
    const [min, max] = config.countLimits[key];
    const scale = isMobile() ? config.mobileScale.density : 1;
    return Math.round(Math.min(max, Math.max(min, density * areaMpx * scale)));
  }

  function layerScales(): { size: number; speed: number } {
    const mobile = isMobile();
    return {
      size: mobile ? config.mobileScale.size : 1,
      speed: mobile ? config.mobileScale.speed : 1,
    };
  }

  function makeFlake(layer: LayerIndex): Flake {
    const profile = layerProfile(layer);
    const scales = layerScales();
    return {
      layer,
      x0: randBetween(-40, width + 40),
      y: randBetween(-80, height),
      size: randRange(profile.size) * scales.size,
      speed: randRange(profile.speed) * scales.speed,
      alpha: randRange(profile.alpha),
      phase: Math.random() * Math.PI * 2,
      swayAmp: randRange(profile.sway),
      // Период задан в секундах — переводим в угловую частоту.
      swayFreq: (Math.PI * 2) / randRange(profile.swayPeriod),
      drift: randRange(profile.drift),
      angle: Math.random() * Math.PI * 2,
      spin: randRange(profile.spin),
      pulse: layer > 0,
      sprite: Math.floor(Math.random() * sprites.length),
    };
  }

  function respawnAtTop(flake: Flake) {
    const profile = layerProfile(flake.layer);
    const scales = layerScales();
    // Перевыпуск сверху со свежими фазами — рисунок не повторяется.
    flake.y = -randBetween(flake.size * 0.5, flake.size * 2);
    flake.x0 = randBetween(-40, width + 40);
    flake.speed = randRange(profile.speed) * scales.speed;
    flake.phase = Math.random() * Math.PI * 2;
    flake.drift = randRange(profile.drift);
    flake.spin = randRange(profile.spin);
    flake.sprite = Math.floor(Math.random() * sprites.length);
  }

  function seed() {
    flakes = [];
    for (const layer of LAYER_INDICES) {
      const count = targetCount(layer);
      for (let i = 0; i < count; i++) flakes.push(makeFlake(layer));
    }
    canvas.dataset.snowfallCount = String(flakes.length);
  }

  /** После ресайза частиц должно стать столько, сколько требует площадь. */
  function retarget() {
    for (const layer of LAYER_INDICES) {
      const target = targetCount(layer);
      const sameLayer = () => flakes.filter((flake) => flake.layer === layer);
      let count = sameLayer().length;
      while (count < target) {
        flakes.push(makeFlake(layer));
        count++;
      }
      while (count > target) {
        const layerFlakes = sameLayer();
        const last = layerFlakes[layerFlakes.length - 1];
        if (!last) break;
        flakes.splice(flakes.indexOf(last), 1);
        count--;
      }
    }
    canvas.dataset.snowfallCount = String(flakes.length);
  }

  /**
   * Синхронизация с фактическим размером холста. Событие resize и
   * window-размеры — не единственные источники правды: во встроенных окнах
   * и панелях resize может не прийти, а window-высота — соврать. Поэтому
   * меряем сам холст (clientWidth/clientHeight) и вызываем applySize из
   * кадра — расхождение живёт не дольше одного кадра.
   */
  function applySize() {
    const previousHeight = height;
    measure();
    const ratio = previousHeight > 0 ? height / previousHeight : 1;
    for (const flake of flakes) {
      flake.y *= ratio;
      flake.x0 = Math.min(Math.max(flake.x0, -60), width + 60);
    }
    retarget();
  }

  function pause() {
    if (!running) return;
    running = false;
    cancelAnimationFrame(raf);
  }

  function resume() {
    if (!started || running || document.hidden) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  function onVisibilityChange() {
    if (document.hidden) pause();
    else resume();
  }

  function frame(now: number) {
    if (!running) return;
    // Размер области может измениться без события resize (встроенные окна,
    // панели): сверяемся каждый кадр по самому холсту, расхождение живёт
    // не дольше одного кадра.
    if (
      canvas.clientWidth !== width ||
      canvas.clientHeight !== height ||
      (window.devicePixelRatio || 1) !== rawDpr
    )
      applySize();
    // Кламп дельты: после долгой паузы рывка не будет.
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    elapsed += dt;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const flake of flakes) {
      flake.y += flake.speed * dt;
      flake.x0 += flake.drift * dt;
      if (flake.y > height + flake.size * 0.5) {
        respawnAtTop(flake);
        continue;
      }
      const margin = flake.swayAmp + flake.size;
      if (flake.x0 < -margin) flake.x0 = width + margin;
      else if (flake.x0 > width + margin) flake.x0 = -margin;
      flake.angle += flake.spin * dt;
      const x =
        flake.x0 +
        Math.sin(elapsed * flake.swayFreq + flake.phase) * flake.swayAmp;
      const pulse = flake.pulse
        ? 1 + Math.sin(elapsed * 0.9 + flake.phase * 2) * 0.12
        : 1;
      // Сдвиг e/f — в физических пикселях бэкинга: css-координаты надо
      // умножать на dpr, иначе на ретине снег сжимается в верхний угол.
      context.setTransform(dpr, 0, 0, dpr, x * dpr, flake.y * dpr);
      context.rotate(flake.angle);
      context.globalAlpha = Math.min(1, flake.alpha * pulse);
      const sprite = sprites[flake.sprite] ?? sprites[0];
      if (!sprite) continue; // sprites не бывает пустым после createSnowfall
      context.drawImage(
        sprite,
        -flake.size / 2,
        -flake.size / 2,
        flake.size,
        flake.size,
      );
    }
    context.globalAlpha = 1;
    raf = requestAnimationFrame(frame);
  }

  function start() {
    if (started) return;
    started = true;
    measure();
    seed();
    document.addEventListener("visibilitychange", onVisibilityChange);
    resume();
  }

  function destroy() {
    pause();
    started = false;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    canvas.remove();
    flakes = [];
    sprites = [];
  }

  return { start, destroy };
}
