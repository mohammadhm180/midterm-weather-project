/* ---------- Constants ---------- */

// Real service addresses (do not point these to local files when submitting)
const GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

// Cached weather data is valid for 30 minutes
const CACHE_MAX_AGE_MS = 30 * 60 * 1000;

// Number of recent cities to remember (bonus)
const MAX_RECENT = 5;

// Storage keys
const UNIT_KEY = "unit";
const RECENT_KEY = "recentCities";

/* ---------- Weather code table (defined once, used by every card) ---------- */

// Each group maps WMO codes to a Persian description and an emoji
const WEATHER_GROUPS = [
  { codes: [0], text: "صاف", icon: "☀️", nightIcon: "🌙" },
  { codes: [1, 2], text: "کمی ابری", icon: "🌤️", nightIcon: "☁️" },
  { codes: [3], text: "ابری", icon: "☁️" },
  { codes: [45, 48], text: "مه", icon: "🌫️" },
  { codes: [51, 53, 55, 56, 57], text: "نم نم باران", icon: "🌦️" },
  { codes: [61, 63, 65, 66, 67], text: "باران", icon: "🌧️" },
  { codes: [71, 73, 75, 77], text: "برف", icon: "❄️" },
  { codes: [80, 81, 82], text: "رگبار باران", icon: "🌧️" },
  { codes: [85, 86], text: "رگبار برف", icon: "🌨️" },
  { codes: [95, 96, 99], text: "رعد و برق", icon: "⛈️" }
];

// Returns { text, icon } for a weather code; unknown codes give "نامشخص"
function getWeatherInfo(code, isDay = 1) {
  const group = WEATHER_GROUPS.find((g) => g.codes.includes(code));
  if (!group) {
    return { text: "نامشخص", icon: "❓" };
  }
  const icon = isDay === 0 && group.nightIcon ? group.nightIcon : group.icon;
  return { text: group.text, icon: icon };
}

/* ---------- DOM references ---------- */

const form = document.getElementById("search-form");
const input = document.getElementById("city-input");
const searchBtn = document.getElementById("search-btn");
const unitBtn = document.getElementById("unit-btn");
const recentBox = document.getElementById("recent");
const messageBox = document.getElementById("message");
const resultsList = document.getElementById("results");
const currentCard = document.getElementById("current");
const forecastBox = document.getElementById("forecast");

/* ---------- App state ---------- */

// What is currently shown on the page
const state = {
  place: null,     // chosen city object from the geocoding API
  data: null,      // forecast response
  fetchedAt: 0,    // time (ms) the data was fetched
  source: "fresh", // "fresh", "cache" or "stale"
  unit: "C",       // "C" or "F"
  loading: false   // true while a request is running
};

/* ---------- Small helpers ---------- */

// Creates an element with an optional class and text (text is set safely)
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Reads a string from localStorage without crashing if storage is blocked
function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}

// Writes a string to localStorage without crashing if storage is full or blocked
function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    // Ignore: the app still works without storage
  }
}

// Formats a number with Persian digits
function faNumber(n) {
  return Number(n).toLocaleString("fa-IR");
}

// Converts Celsius to the selected unit and formats it, e.g. "۱۲°C"
function formatTemp(celsius) {
  const value = state.unit === "F" ? (celsius * 9) / 5 + 32 : celsius;
  return faNumber(Math.round(value)) + "°" + state.unit;
}

// Creates a span that keeps a number and its unit in the right order inside RTL text
function ltrSpan(text) {
  return el("span", "ltr", text);
}

/* ---------- Messages and loading ---------- */

// Shows a message in the message area; type is "info", "error" or "warn"
function showMessage(text, type = "info") {
  messageBox.textContent = text;
  messageBox.className = "message " + type;
  messageBox.hidden = false;
}

// Hides the message area
function clearMessage() {
  messageBox.hidden = true;
  messageBox.textContent = "";
}

// Hides weather cards and the city list
function clearOutput() {
  resultsList.hidden = true;
  resultsList.replaceChildren();
  currentCard.hidden = true;
  forecastBox.hidden = true;
}

// Enables or disables the search button while waiting for a response
function setLoading(isLoading) {
  state.loading = isLoading;
  searchBtn.disabled = isLoading;
  searchBtn.textContent = isLoading ? "در حال دریافت…" : "جستجو";
}

// Runs an async task with the loading state on, and always turns it off after
async function runWithLoading(task) {
  if (state.loading) return;
  setLoading(true);
  try {
    await task();
  } finally {
    setLoading(false);
  }
}

/* ---------- Cache (localStorage) ---------- */

// Builds the cache key from coordinates, not from the typed text
function cacheKey(place) {
  return "weather:" + place.latitude.toFixed(2) + "," + place.longitude.toFixed(2);
}

// Reads a cache entry: { time, data } or null if missing or broken
function readCache(place) {
  const raw = storageGet(cacheKey(place));
  if (!raw) return null;
  try {
    const entry = JSON.parse(raw);
    if (entry && typeof entry.time === "number" && entry.data) return entry;
  } catch (e) {
    // Broken JSON is treated as no cache
  }
  return null;
}

// Saves the forecast response together with the fetch time
function writeCache(place, data) {
  storageSet(cacheKey(place), JSON.stringify({ time: Date.now(), data: data }));
}

/* ---------- Recent cities (bonus) ---------- */

// Loads the list of recent cities from localStorage
function loadRecent() {
  try {
    const list = JSON.parse(storageGet(RECENT_KEY));
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

// Adds a city to the top of the recent list, removing duplicates, keeping five
function addRecent(place) {
  const key = cacheKey(place);
  const list = loadRecent().filter((p) => cacheKey(p) !== key);
  list.unshift(place);
  storageSet(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  renderRecent();
}

// Draws the recent cities as buttons; clicking one skips the geocoding API
function renderRecent() {
  const list = loadRecent();
  recentBox.replaceChildren();
  recentBox.hidden = list.length === 0;
  list.forEach((place) => {
    const btn = el("button", "btn btn-ghost", place.name);
    btn.type = "button";
    btn.addEventListener("click", () => {
      clearMessage();
      clearOutput();
      runWithLoading(() => loadWeather(place));
    });
    recentBox.appendChild(btn);
  });
}

/* ---------- Unit switch (bonus) ---------- */

// Updates the label of the unit button
function renderUnitButton() {
  unitBtn.textContent = state.unit === "C" ? "نمایش بر حسب °F" : "نمایش بر حسب °C";
}

// Switches between Celsius and Fahrenheit without any new request
function toggleUnit() {
  state.unit = state.unit === "C" ? "F" : "C";
  storageSet(UNIT_KEY, state.unit);
  renderUnitButton();
  if (state.data) renderWeather();
}

/* ---------- Searching for a city ---------- */

// Handles form submit: validates input then searches
function handleSubmit(event) {
  event.preventDefault();
  const name = input.value.trim();
  clearMessage();
  if (!name) {
    clearOutput();
    showMessage("لطفاً نام یک شهر را وارد کنید.", "error");
    return;
  }
  clearOutput();
  runWithLoading(() => searchCity(name));
}

// Calls the geocoding API and decides what to show next
async function searchCity(name) {
  const url = GEO_URL + "?name=" + encodeURIComponent(name) + "&count=5&language=fa";
  let json;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error("HTTP " + response.status);
    json = await response.json();
  } catch (e) {
    showMessage("ارتباط با سرویس برقرار نشد. اینترنت خود را بررسی کنید و دوباره تلاش کنید.", "error");
    return;
  }

  // The service answers 200 with no "results" field when nothing is found
  if (!json.results || json.results.length === 0) {
    showMessage("شهری با این نام پیدا نشد.", "error");
    return;
  }

  if (json.results.length === 1) {
    await loadWeather(json.results[0]);
  } else {
    renderResults(json.results);
  }
}

// Shows the list of matching cities so the user can pick one
function renderResults(places) {
  resultsList.replaceChildren();
  places.forEach((place) => {
    const li = el("li");
    const btn = el("button", "result-btn");
    btn.type = "button";
    btn.appendChild(el("div", "", place.name));
    const parts = [place.admin1, place.country].filter(Boolean);
    btn.appendChild(el("div", "result-sub", parts.join("، ")));
    btn.addEventListener("click", () => {
      clearMessage();
      resultsList.hidden = true;
      runWithLoading(() => loadWeather(place));
    });
    li.appendChild(btn);
    resultsList.appendChild(li);
  });
  resultsList.hidden = false;
  showMessage("چند شهر پیدا شد. یکی را انتخاب کنید.");
}

/* ---------- Loading the weather ---------- */

// Builds the forecast request URL on a single line
function buildForecastUrl(place) {
  return (
    FORECAST_URL +
    "?latitude=" + place.latitude +
    "&longitude=" + place.longitude +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    "&timezone=auto&forecast_days=7"
  );
}

// Shows weather from cache if it is fresh, otherwise fetches it (falls back to old cache on failure)
async function loadWeather(place) {
  clearMessage();
  const cached = readCache(place);

  // Fresh cache: no request needed
  if (cached && Date.now() - cached.time < CACHE_MAX_AGE_MS) {
    setWeather(place, cached.data, cached.time, "cache");
    return;
  }

  try {
    const response = await fetch(buildForecastUrl(place));
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    if (!data.current || !data.daily) throw new Error("Bad response");
    writeCache(place, data);
    setWeather(place, data, Date.now(), "fresh");
  } catch (e) {
    if (cached) {
      // Bonus: show the old data with a clear label
      setWeather(place, cached.data, cached.time, "stale");
    } else {
      showMessage("دریافت وضعیت هوا ناموفق بود. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.", "error");
    }
  }
}

// Stores what to show in the state, remembers the city, and draws the page
function setWeather(place, data, fetchedAt, source) {
  state.place = place;
  state.data = data;
  state.fetchedAt = fetchedAt;
  state.source = source;
  addRecent(place);
  renderWeather();
}

/* ---------- Rendering ---------- */

// Returns the Persian text about the age of the data, e.g. "۵ دقیقه پیش"
function minutesAgoText(timeMs) {
  const minutes = Math.floor((Date.now() - timeMs) / 60000);
  return minutes < 1 ? "کمتر از یک دقیقه پیش" : faNumber(minutes) + " دقیقه پیش";
}

// Creates one small fact box (label and value) for the current card
function makeFact(label, valueText) {
  const box = el("div", "fact");
  box.appendChild(el("div", "fact-label", label));
  const value = el("div", "fact-value");
  value.appendChild(ltrSpan(valueText));
  box.appendChild(value);
  return box;
}

// Draws the current weather card and the seven forecast cards
function renderWeather() {
  const { place, data } = state;
  const c = data.current;
  const units = data.current_units || {};
  const info = getWeatherInfo(c.weather_code, c.is_day);

  // Day or night look is controlled by one CSS class only
  currentCard.classList.toggle("night", c.is_day === 0);
  currentCard.replaceChildren();

  const placeText = [place.name, place.country].filter(Boolean).join("، ");
  currentCard.appendChild(el("h2", "current-place", placeText));

  const main = el("div", "current-main");
  main.appendChild(el("div", "current-icon", info.icon));
  const tempWrap = el("div");
  const temp = el("div", "current-temp");
  temp.appendChild(ltrSpan(formatTemp(c.temperature_2m)));
  tempWrap.appendChild(temp);
  tempWrap.appendChild(el("div", "current-desc", info.text));
  main.appendChild(tempWrap);
  currentCard.appendChild(main);

  const facts = el("div", "current-facts");
  facts.appendChild(makeFact("دمای احساسی", formatTemp(c.apparent_temperature)));
  facts.appendChild(makeFact("رطوبت", faNumber(c.relative_humidity_2m) + (units.relative_humidity_2m || "%")));
  facts.appendChild(makeFact("سرعت باد", faNumber(c.wind_speed_10m) + " " + (units.wind_speed_10m || "km/h")));
  currentCard.appendChild(facts);

  // Note about where the data came from
  if (state.source === "cache") {
    currentCard.appendChild(
      el("p", "current-note", "این داده از حافظه‌ی موقت آمده و " + minutesAgoText(state.fetchedAt) + " گرفته شده است.")
    );
  } else if (state.source === "stale") {
    currentCard.appendChild(
      el("p", "current-note", "داده‌ی قدیمی: دریافت داده‌ی جدید ناموفق بود و این داده " + minutesAgoText(state.fetchedAt) + " گرفته شده است.")
    );
  }
  currentCard.hidden = false;

  renderForecast();

  if (state.source === "stale") {
    showMessage("اتصال به سرویس برقرار نشد؛ داده‌ی قدیمی همین شهر نمایش داده می‌شود.", "warn");
  }
}

// Draws the seven day cards from the "object of arrays" daily response
function renderForecast() {
  const daily = state.data.daily;
  forecastBox.replaceChildren();

  daily.time.forEach((dateText, i) => {
    const info = getWeatherInfo(daily.weather_code[i], 1);
    const card = el("div", "day-card");

    // First card says "امروز", the others show the Persian weekday
    const dayName =
      i === 0
        ? "امروز"
        : new Date(dateText).toLocaleDateString("fa-IR", { weekday: "long", timeZone: "UTC" });
    card.appendChild(el("div", "day-name", dayName));
    card.appendChild(el("div", "day-icon", info.icon));
    card.appendChild(el("div", "day-desc", info.text));

    const temps = el("div", "day-temps");
    temps.appendChild(ltrSpan(formatTemp(daily.temperature_2m_max[i])));
    temps.appendChild(document.createTextNode(" "));
    const min = el("span", "day-min");
    min.appendChild(ltrSpan(formatTemp(daily.temperature_2m_min[i])));
    temps.appendChild(min);
    card.appendChild(temps);

    const rain = el("div", "day-rain");
    rain.appendChild(document.createTextNode("بارش: "));
    rain.appendChild(ltrSpan(faNumber(daily.precipitation_probability_max[i]) + "%"));
    card.appendChild(rain);

    forecastBox.appendChild(card);
  });

  forecastBox.hidden = false;
}

/* ---------- Start ---------- */

// Restores saved settings and connects the event listeners
function init() {
  state.unit = storageGet(UNIT_KEY) === "F" ? "F" : "C";
  renderUnitButton();
  renderRecent();
  form.addEventListener("submit", handleSubmit);
  unitBtn.addEventListener("click", toggleUnit);
}

init();
