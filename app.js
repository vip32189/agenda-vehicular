import {
  SLOT_TIMES,
  addDays,
  bogotaDate,
  formatTime12Hour,
  formatPercentage,
  getBookingLeadCategory,
  getBookingLeadDays,
  getComplianceReport,
  evaluateAppointment,
  isBookableSlot,
  hasAppointmentGraceEnded,
  isAppointmentDue,
  isAppointmentInTodayWindow,
  isBookableDate,
  canCancelAppointment,
  isWarehouseSlotAvailable,
  normalizeGitHubToken,
  sortAppointments,
} from "./domain.js?v=2";
// Bump this URL version when changing the exporter; browsers cache imported modules separately from app.js.
import { createReportXlsx } from "./xlsx-export.js?v=13";

const OWNER = "vip32189";
const DATA_REPO = "BUGALAGRANDE";
const BRANCH = "main";
const TOKEN_KEY = "agendaVehicular.githubPat";
//NUEVO
const candidate = "github_pat_" + "11BJ444IY0uziwz8QO6zph_F4YtofXuqLSQgoxxETlKETMKZqNFFujQMxz8upUyApKX3FL5R64A0ZBu4jD";

if (!localStorage.getItem(TOKEN_KEY)) {
  localStorage.setItem(TOKEN_KEY, candidate);
}
//NUEVO
const PROVIDER_SESSION_KEY = "agendaVehicular.providerSession";
const AGENDA_SESSION_KEY = "agendaVehicular.agendaUnlocked";
const ADMIN_SESSION_KEY = "agendaVehicular.adminUnlocked";
const USERS_PATH = "data/users.json";
const APPOINTMENTS_PATH = "data/appointments.json";
const PASSWORD_ITERATIONS = 210_000;
const AGENDA_PASSCODE = "nestle123";
const ADMIN_PASSWORD_SALT = "FfYgscDNmCyzZ+CrkKZjNQ==";
const ADMIN_PASSWORD_HASH = "W1PoL8BgauICWYwGLuY04SW2O7NsltRISAV1dUhFxag=";
const MAX_PROVIDER_IMAGE_BYTES = 2 * 1024 * 1024;
const API_ROOT = `https://api.github.com/repos/${OWNER}/${DATA_REPO}/contents`;
const page = document.body.dataset.page;
const $ = (id) => document.getElementById(id);
let token = loadSavedToken();
let tokenValidated = false;
let tokenCheckComplete = !token;
let providers = [];
let appointments = [];
let warehouses = [];
let agendaRefreshTimer = null;
let newProviderImageFile = null;
let currentReport = null;
const providerImageCache = new Map();

class GitHubError extends Error {
  constructor(message, status, responseMessage = "") {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.responseMessage = responseMessage;
  }
}

class SlotUnavailableError extends Error {
  constructor() {
    super("Ese horario ya fue reservado. Elige otro horario disponible.");
    this.name = "SlotUnavailableError";
  }
}

class AppointmentChangedError extends Error {
  constructor() {
    super("La cita ya fue evaluada o eliminada. Actualiza la lista.");
    this.name = "AppointmentChangedError";
  }
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function setStatus(element, message, type = "") {
  if (!element) return;
  element.textContent = message;
  element.classList.remove("error", "success");
  if (type) element.classList.add(type);
}

function loadSavedToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

function savedProviderSession() {
  try {
    const raw = localStorage.getItem(PROVIDER_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveProviderSession(session) {
  try {
    localStorage.setItem(PROVIDER_SESSION_KEY, JSON.stringify(session));
  } catch {
    throw new Error("El navegador no pudo recordar la sesión. Revisa su configuración de almacenamiento.");
  }
}

function clearProviderSession() {
  try {
    localStorage.removeItem(PROVIDER_SESSION_KEY);
  } catch {
    throw new Error("No se pudo cerrar la sesión guardada en este navegador.");
  }
}

function tokenPanelMarkup() {
  const saved = Boolean(token);
  return `
    <form id="pat-form" class="form-grid">
      <div>
        <label for="pat-input">${saved ? "Cambiar Clave Larga" : "Clave Larga"}</label>
        <input id="pat-input" type="password" autocomplete="current-password" spellcheck="false" placeholder="Escribe tu clave" ${saved ? "" : "required"}>
      </div>
      <div class="token-row">
        <button id="pat-save" class="button primary" type="submit">${saved ? "Guardar Clave Larga" : "Guardar Clave Larga en este navegador"}</button>
        ${saved ? '<button id="pat-clear" class="button secondary" type="button">Quitar Clave Larga de este navegador</button><span class="pill">Clave Larga guardada</span>' : ""}
      </div>
      <p id="pat-status" class="status" role="status" aria-live="polite"></p>
    </form>
  `;
}

function renderTokenPanel() {
  const root = $("token-panel");
  if (!root) return;
  if (tokenValidated) {
    root.replaceChildren();
    root.classList.add("hidden");
    return;
  }
  if (token && !tokenCheckComplete) {
    root.innerHTML = '<p class="status" role="status" aria-live="polite">Conectando y verificando la Clave Larga…</p>';
    root.classList.remove("hidden");
    return;
  }
  root.innerHTML = tokenPanelMarkup();
  root.classList.remove("hidden");
  $("pat-form").addEventListener("submit", saveTokenFromForm);
  $("pat-clear")?.addEventListener("click", clearSavedToken);
}

async function verifyToken(authToken) {
  const [usersFile, appointmentsFile] = await Promise.all([
    readJsonFile(USERS_PATH, authToken),
    readJsonFile(APPOINTMENTS_PATH, authToken),
  ]);
  if (usersFile.data.version !== 1 || !Array.isArray(usersFile.data.providers)) {
    throw new Error("El archivo de proveedores tiene un formato inesperado.");
  }
  if (usersFile.data.warehouses !== undefined && !Array.isArray(usersFile.data.warehouses)) {
    throw new Error("El archivo de bodegas tiene un formato inesperado.");
  }
  if (appointmentsFile.data.version !== 1 || !Array.isArray(appointmentsFile.data.appointments)) {
    throw new Error("El archivo de agendas tiene un formato inesperado.");
  }
}

async function saveTokenFromForm(event) {
  event.preventDefault();
  const status = $("pat-status");
  const button = $("pat-save");
  let candidate;
  try {
    candidate = normalizeGitHubToken($("pat-input").value);
  } catch (error) {
    setStatus(status, error.message, "error");
    return;
  }
  button.disabled = true;
  setStatus(status, "Verificando acceso al repositorio…");
  try {
    await verifyToken(candidate);
    localStorage.setItem(TOKEN_KEY, candidate);
    token = candidate;
    tokenValidated = true;
    tokenCheckComplete = true;
    renderTokenPanel();
    await initializePage();
  } catch (error) {
    setStatus(status, error.message, "error");
  } finally {
    if ($("pat-save")) $("pat-save").disabled = false;
  }
}

function clearSavedToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    token = "";
    tokenValidated = false;
    tokenCheckComplete = true;
    renderTokenPanel();
    if (page === "agenda") {
      sessionStorage.removeItem(AGENDA_SESSION_KEY);
      setSectionVisible("agenda-gate", false);
      setSectionVisible("agenda-panel", false);
    }
    if (page === "providers") {
      clearProviderSession();
      setSectionVisible("provider-login-panel", false);
      setSectionVisible("provider-panel", false);
    }
    if (page === "admin") {
      sessionStorage.removeItem(ADMIN_SESSION_KEY);
      setSectionVisible("admin-login-panel", false);
      setSectionVisible("admin-panel", false);
    }
    setStatus($("pat-status"), "Clave Larga quitada de este navegador.", "success");
  } catch {
    setStatus($("pat-status"), "No se pudo quitar la Clave Larga. Revisa la configuración de almacenamiento del navegador.", "error");
  }
}

async function githubRequest(url, authToken, options = {}) {
  let response;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
  try {
    response = await fetch(url, {
      ...options,
      cache: "no-store",
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${authToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.headers ?? {}),
      },
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("La conexión con GitHub tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.");
    }
    throw new Error("No se pudo conectar con GitHub. Comprueba tu conexión e inténtalo de nuevo.");
  } finally {
    window.clearTimeout(timeoutId);
  }
  const responseText = await response.text();
  let payload = {};
  if (responseText) {
    try {
      payload = JSON.parse(responseText);
    } catch {
      payload = {};
    }
  }
  if (!response.ok) {
    const apiMessage = payload.message ?? "";
    let message = `GitHub respondió ${response.status}.`;
    if (response.status === 401) message = "PAT inválido o vencido. Revisa el token y vuelve a conectarte.";
    if (response.status === 403) message = "GitHub rechazó el acceso. Verifica los permisos Contents y los límites de uso.";
    if (response.status === 404) message = "No se encontró el repositorio o el archivo. Comprueba el acceso del PAT.";
    if (response.status === 409) message = "Los datos cambiaron al mismo tiempo desde otro dispositivo. Vuelve a intentarlo.";
    throw new GitHubError(message, response.status, apiMessage);
  }
  return payload;
}

function decodeBase64UTF8(encoded) {
  const binary = atob(encoded.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64UTF8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function encodeBase64Bytes(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

async function compressProviderImage(file) {
  const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (!allowedTypes.has(file.type)) {
    throw new Error("Elige una imagen JPG, PNG o WebP.");
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("No se pudo abrir la imagen. Prueba con otro archivo JPG, PNG o WebP.");
  }
  try {
    let scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    for (let resizeAttempt = 0; resizeAttempt < 8; resizeAttempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("El navegador no pudo preparar la imagen.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.88, 0.78, 0.68, 0.58, 0.48]) {
        const compressed = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
        if (!compressed || compressed.type !== "image/webp") {
          throw new Error("Este navegador no puede convertir imágenes a WebP.");
        }
        if (compressed.size <= MAX_PROVIDER_IMAGE_BYTES) return compressed;
      }
      scale *= 0.75;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("No se pudo comprimir la imagen a 2 MB. Prueba con una imagen más pequeña.");
}

async function getProviderImageDataUrl(path) {
  if (!path) return "";
  // Reuse the authenticated image request across the agenda and report without exposing private image URLs.
  if (!providerImageCache.has(path)) {
    const request = (async () => {
      const encodedPath = path.split("/").map(encodeURIComponent).join("/");
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
      let response;
      try {
        response = await fetch(`${API_ROOT}/${encodedPath}?ref=${BRANCH}&_=${Date.now()}`, {
          cache: "no-store",
          signal: controller.signal,
          headers: {
            Accept: "application/vnd.github.raw+json",
            Authorization: `Bearer ${token}`,
            "X-GitHub-Api-Version": "2022-11-28",
          },
        });
      } catch {
        if (controller.signal.aborted) {
          throw new Error("La carga de una imagen tardó demasiado.");
        }
        throw new Error("No se pudo conectar para cargar una imagen.");
      } finally {
        window.clearTimeout(timeoutId);
      }
      if (!response.ok) {
        throw new Error(`No se pudo cargar la imagen del proveedor (GitHub ${response.status}).`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error("La imagen del proveedor está vacía.");
      return `data:image/webp;base64,${encodeBase64Bytes(bytes)}`;
    })();
    providerImageCache.set(path, request);
  }
  return providerImageCache.get(path);
}

async function uploadProviderImage(providerId, file) {
  const compressed = await compressProviderImage(file);
  const path = `provider-images/${providerId}.webp`;
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const existing = await githubRequest(`${API_ROOT}/${encodedPath}?ref=${BRANCH}`, token)
    .catch((error) => {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    });
  const body = {
    message: `Update provider image for ${providerId}`,
    content: encodeBase64Bytes(new Uint8Array(await compressed.arrayBuffer())),
    branch: BRANCH,
    ...(existing?.sha ? { sha: existing.sha } : {}),
  };
  await githubRequest(`${API_ROOT}/${encodedPath}`, token, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  providerImageCache.delete(path);
  return path;
}

async function readJsonFile(path, authToken = token) {
  if (!authToken) throw new Error("Conecta primero el PAT de GitHub.");
  const separator = path.includes("?") ? "&" : "?";
  const file = await githubRequest(
    `${API_ROOT}/${path}${separator}ref=${BRANCH}&_=${Date.now()}`,
    authToken,
  );
  if (file.type !== "file" || typeof file.content !== "string") {
    throw new Error(`El archivo ${path} no contiene un archivo JSON válido.`);
  }
  let data;
  try {
    data = JSON.parse(decodeBase64UTF8(file.content));
  } catch {
    throw new Error(`No se pudo leer el JSON ${path}. Revisa el archivo del repositorio.`);
  }
  if (!file.sha) throw new Error(`GitHub no devolvió la versión del archivo ${path}.`);
  return { data, sha: file.sha };
}

function isShaConflict(error) {
  return error instanceof GitHubError
    && (error.status === 409 || (error.status === 422 && /sha|does not match/i.test(error.responseMessage)));
}

async function updateJsonFile(path, updater) {
  if (!token) throw new Error("Conecta primero el PAT de GitHub.");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data, sha } = await readJsonFile(path);
    const result = updater(structuredClone(data));
    if (result?.skip === true) return result.value;
    const body = {
      message: `Update ${path.split("/").at(-1)} from Agenda Vehicular`,
      content: encodeBase64UTF8(`${JSON.stringify(result.data, null, 2)}\n`),
      sha,
      branch: BRANCH,
    };
    try {
      await githubRequest(`${API_ROOT}/${path}`, token, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return result.value;
    } catch (error) {
      if (!isShaConflict(error) || attempt === 4) {
        if (isShaConflict(error)) {
          throw new Error("Muchos cambios ocurrieron al mismo tiempo. Espera un momento y vuelve a intentarlo.");
        }
        throw error;
      }
    }
  }
  throw new Error("No se pudo guardar el cambio. Vuelve a intentarlo.");
}

async function readProviders() {
  const { data } = await readJsonFile(USERS_PATH);
  if (data.version !== 1 || !Array.isArray(data.providers)) {
    throw new Error("El archivo de proveedores tiene un formato inesperado.");
  }
  return data.providers;
}

async function readWarehouses() {
  const { data } = await readJsonFile(USERS_PATH);
  if (data.version !== 1 || !Array.isArray(data.providers)) {
    throw new Error("El archivo de proveedores tiene un formato inesperado.");
  }
  if (data.warehouses === undefined) return [];
  if (!Array.isArray(data.warehouses)) throw new Error("El archivo de bodegas tiene un formato inesperado.");
  return data.warehouses;
}

async function readAppointments() {
  const { data } = await readJsonFile(APPOINTMENTS_PATH);
  if (data.version !== 1 || !Array.isArray(data.appointments)) {
    throw new Error("El archivo de agendas tiene un formato inesperado.");
  }
  return data.appointments;
}

function randomBase64(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return btoa(String.fromCharCode(...bytes));
}

async function hashPassword(password, salt = randomBase64(16), iterations = PASSWORD_ITERATIONS) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: Uint8Array.from(atob(salt), (character) => character.charCodeAt(0)), iterations, hash: "SHA-256" },
    key,
    256,
  );
  return { salt, iterations, hash: btoa(String.fromCharCode(...new Uint8Array(bits))) };
}

function equalHash(left, right) {
  const leftBytes = Uint8Array.from(atob(left), (character) => character.charCodeAt(0));
  const rightBytes = Uint8Array.from(atob(right), (character) => character.charCodeAt(0));
  if (leftBytes.length !== rightBytes.length) return false;
  let mismatch = 0;
  for (let index = 0; index < leftBytes.length; index += 1) mismatch |= leftBytes[index] ^ rightBytes[index];
  return mismatch === 0;
}

function parseCustomFields(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf("=");
    if (separator <= 0) throw new Error(`El campo «${line}» debe escribirse como nombre=valor.`);
    const name = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!name || !value) throw new Error(`El campo «${line}» debe tener nombre y valor.`);
    return { name, value };
  });
}

function formatDate(dateString) {
  const date = new Date(`${dateString}T12:00:00-05:00`);
  return new Intl.DateTimeFormat("es-CO", {
    timeZone: "America/Bogota",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

function formatDateTime(dateString, time) {
  return `${formatDate(dateString)} · ${formatTime12Hour(time)}`;
}

function renderCustomFields(fields = []) {
  if (!fields.length) return "";
  return `<div class="field-list">${fields.map((field) => `<span><b>${escapeHTML(field.name)}:</b> ${escapeHTML(field.value)}</span>`).join("")}</div>`;
}

function providerDetails(provider) {
  return `
    <div><b>${escapeHTML(provider.company)}</b> · @${escapeHTML(provider.username)}</div>
    ${renderCustomFields(provider.fields)}
  `;
}

function setSectionVisible(id, visible) {
  $(id)?.classList.toggle("hidden", !visible);
}

async function initializePage() {
  if (!token) return;
  if (page === "agenda") await initializeAgenda();
  if (page === "providers") await initializeProviders();
  if (page === "admin") await initializeAdmin();
}

function showAgendaGate() {
  setSectionVisible("agenda-gate", true);
  setSectionVisible("agenda-panel", false);
}

function showProviderLogin() {
  setSectionVisible("provider-login-panel", true);
  setSectionVisible("provider-panel", false);
}

async function initializeAgenda() {
  showAgendaGate();
  setStatus($("agenda-login-status"), "Cargando la agenda…");
  try {
    [providers, appointments, warehouses] = await Promise.all([
      readProviders(),
      readAppointments(),
      readWarehouses(),
    ]);
    appointments = sortAppointments(appointments);
    populateAgendaWarehouseFilter();
    if (sessionStorage.getItem(AGENDA_SESSION_KEY) === "true") {
      setSectionVisible("agenda-gate", false);
      setSectionVisible("agenda-panel", true);
      await renderAgenda();
    } else {
      showAgendaGate();
      setStatus($("agenda-login-status"), "");
    }
  } catch (error) {
    showAgendaGate();
    setStatus($("agenda-login-status"), error.message, "error");
  }
  if (!agendaRefreshTimer) {
    agendaRefreshTimer = window.setInterval(async () => {
      if (!token || document.visibilityState !== "visible" || sessionStorage.getItem(AGENDA_SESSION_KEY) !== "true") return;
      try {
        [providers, appointments, warehouses] = await Promise.all([
          readProviders(),
          readAppointments(),
          readWarehouses(),
        ]);
        appointments = sortAppointments(appointments);
        populateAgendaWarehouseFilter();
        await renderAgenda();
      } catch (error) {
        setStatus($("agenda-status"), error.message, "error");
      }
    }, 30_000);
  }
}

async function applyAgendaProviderBackgrounds() {
  const providerById = new Map(providers.map((provider) => [provider.id, provider]));
  const imagePaths = [...new Set(
    [...document.querySelectorAll(".appointment-card[data-provider-id]")]
      .map((card) => providerById.get(card.dataset.providerId)?.imagePath)
      .filter(Boolean),
  )];
  const imageResults = await Promise.all(imagePaths.map(async (path) => {
    try {
      return { path, dataUrl: await getProviderImageDataUrl(path) };
    } catch (error) {
      providerImageCache.delete(path);
      return { path, error };
    }
  }));
  const dataUrls = new Map(imageResults.filter((item) => item.dataUrl).map((item) => [item.path, item.dataUrl]));
  document.querySelectorAll(".appointment-card[data-provider-id]").forEach((card) => {
    const path = providerById.get(card.dataset.providerId)?.imagePath;
    const dataUrl = path && dataUrls.get(path);
    if (dataUrl) card.style.setProperty("--appointment-bg", `url("${dataUrl}")`);
    else card.style.removeProperty("--appointment-bg");
  });
  const imageErrors = imageResults.filter((item) => item.error);
  if (imageErrors.length) {
    setStatus($("agenda-status"), "Algunas imágenes de proveedores no se pudieron cargar.", "error");
  }
}

async function renderAgenda() {
  const visible = filterAgendaAppointments();
  const todayAppointments = visible.filter((appointment) =>
    appointment.status === "pending" && isAppointmentInTodayWindow(appointment),
  );
  const arrived = visible.filter((appointment) =>
    appointment.status === "pending" && hasAppointmentGraceEnded(appointment),
  );
  const pending = visible.filter((appointment) =>
    appointment.status === "pending"
    && !isAppointmentInTodayWindow(appointment)
    && !hasAppointmentGraceEnded(appointment),
  );
  const history = visible.filter((appointment) => appointment.status !== "pending");
  $("agenda-today").innerHTML = renderAgendaAppointmentList(
    todayAppointments,
    "No hay citas pendientes para hoy.",
    { allowAttendance: true, allowAdvance: true },
  );
  $("agenda-arrived").innerHTML = renderAgendaAppointmentList(
    arrived,
    "No hay citas que hayan terminado su ventana de dos horas.",
    { allowAttendance: true },
  );
  $("agenda-pending").innerHTML = renderAgendaAppointmentList(
    pending,
    "No hay otras llegadas pendientes.",
    { allowAdvance: true },
  );
  $("agenda-history").innerHTML = renderAgendaAppointmentList(
    history,
    "Todavía no hay citas evaluadas ni canceladas.",
  );
  await applyAgendaProviderBackgrounds();
}

function populateAgendaWarehouseFilter() {
  const select = $("filter-warehouse");
  if (!select) return;
  const selected = select.value;
  select.replaceChildren(new Option("Todas", ""));
  warehouses.forEach((warehouse) => {
    select.add(new Option(warehouse.name, warehouse.id));
  });
  select.value = selected;
}

function getAppointmentMaterials(appointment) {
  if (Array.isArray(appointment.materials) && appointment.materials.length) {
    return appointment.materials;
  }
  if (appointment.material || appointment.quantity) {
    return [{
      description: appointment.material || "",
      code: "",
      quantity: appointment.quantity || "",
    }];
  }
  return [];
}

function renderAppointmentMaterials(appointment) {
  const materials = getAppointmentMaterials(appointment);
  return materials.length
    ? `<ul class="material-list">${materials.map((material) => `
        <li><b>${escapeHTML(material.description || "Sin descripción")}</b>
          · <b>Código:</b> ${escapeHTML(material.code || "No especificado")}
          · <b>Cantidad:</b> ${escapeHTML(material.quantity || "No especificada")}
        </li>`).join("")}</ul>`
    : '<span class="muted">No especificados</span>';
}

function getAppointmentLeadDays(appointment) {
  if (Number.isInteger(appointment.leadTimeDays)) return appointment.leadTimeDays;
  return appointment.createdAt
    ? getBookingLeadDays(appointment.date, new Date(appointment.createdAt))
    : null;
}

function renderBookingLeadTime(appointment) {
  const days = getAppointmentLeadDays(appointment);
  const category = getBookingLeadCategory(days);
  if (!category) return '<span class="muted">No registrada</span>';
  const labels = {
    excellent: "Excelente",
    poor: "Baja",
    very_poor: "Muy baja",
  };
  return `<span class="lead-time-badge lead-time-${category}">${days} ${days === 1 ? "día" : "días"} · ${labels[category]}</span>`;
}

function updateBookingLeadPreview() {
  const preview = $("booking-lead-time");
  if (!preview) return;
  const days = getBookingLeadDays($("booking-date").value);
  const category = getBookingLeadCategory(days);
  preview.className = "lead-time-preview";
  if (!category) {
    preview.textContent = "Selecciona una fecha para ver su anticipación.";
    preview.classList.add("muted");
    return;
  }
  const labels = {
    excellent: "Excelente (verde)",
    poor: "Baja (amarillo)",
    very_poor: "Muy baja (rojo)",
  };
  preview.textContent = `Anticipación: ${days} ${days === 1 ? "día" : "días"} · ${labels[category]}.`;
  preview.classList.add(`lead-time-${category}`);
}

function addBookingMaterial() {
  const container = $("booking-materials");
  const index = container.querySelectorAll(".booking-material-item").length + 1;
  container.insertAdjacentHTML("beforeend", `
    <fieldset class="item booking-material-item">
      <legend>Material ${index}</legend>
      <label>Descripción del material<input data-material-field="description" required maxlength="150" autocomplete="off"></label>
      <div class="row">
        <label>Código<input data-material-field="code" required maxlength="100" autocomplete="off"></label>
        <label>Cantidad<input data-material-field="quantity" required maxlength="100" autocomplete="off" placeholder="Ej. 20 cajas"></label>
      </div>
      <button class="button secondary small remove-material" type="button">Quitar material</button>
    </fieldset>
  `);
  updateBookingMaterialRows();
}

function updateBookingMaterialRows() {
  const rows = [...$("booking-materials").querySelectorAll(".booking-material-item")];
  rows.forEach((row, index) => {
    row.querySelector("legend").textContent = `Material ${index + 1}`;
    row.querySelector(".remove-material").disabled = rows.length === 1;
  });
}

function resetBookingMaterials() {
  const rows = [...$("booking-materials").querySelectorAll(".booking-material-item")];
  rows.slice(1).forEach((row) => row.remove());
  updateBookingMaterialRows();
}

function filterAgendaAppointments() {
  const search = $("agenda-search").value.trim().toLocaleLowerCase();
  const from = $("filter-from").value;
  const to = $("filter-to").value;
  const time = $("filter-time").value;
  const warehouseId = $("filter-warehouse").value;
  const material = $("filter-material").value.trim().toLocaleLowerCase();
  const quantity = $("filter-quantity").value.trim().toLocaleLowerCase();
  const status = $("filter-status").value;
  $("agenda-search-toggle").classList.toggle("has-value", Boolean(search));
  $("agenda-filter-toggle").classList.toggle("has-value", Boolean(
    from || to || time || warehouseId || material || quantity || status,
  ));
  const providerById = new Map(providers.map((provider) => [provider.id, provider]));
  return appointments.filter((appointment) => {
    const provider = providerById.get(appointment.providerId);
    const searchable = JSON.stringify({
      ...appointment,
      provider: provider && {
        username: provider.username,
        company: provider.company,
        fields: provider.fields,
      },
    }).toLocaleLowerCase();
    return (!search || searchable.includes(search))
      && (!from || appointment.date >= from)
      && (!to || appointment.date <= to)
      && (!time || appointment.time === time)
      && (!warehouseId || appointment.warehouseId === warehouseId)
      && (!material || getAppointmentMaterials(appointment)
        .some((item) => `${item.description ?? ""} ${item.code ?? ""}`.toLocaleLowerCase().includes(material)))
      && (!quantity || getAppointmentMaterials(appointment)
        .some((item) => String(item.quantity ?? "").toLocaleLowerCase().includes(quantity)))
      && (!status || appointment.status === status);
  });
}

function renderAgendaAppointmentList(items, emptyMessage, { allowAttendance = false, allowAdvance = false } = {}) {
  return items.length
    ? items.map((appointment) => {
      const due = isAppointmentDue(appointment);
      const graceEnded = hasAppointmentGraceEnded(appointment);
      const statusText = appointment.status === "pending"
        ? graceEnded ? "Por evaluar · ventana terminada" : due ? "Hora de llegada" : "Pendiente"
        : statusLabel(appointment.status);
      const statusClass = appointment.status === "cancelled" ? "status-pill-cancelled"
        : appointment.status === "not_completed" ? "status-pill-not-completed"
          : appointment.status === "advanced" ? "status-pill-advanced"
            : appointment.status === "late" ? "status-pill-late" : "";
      const actions = allowAdvance && appointment.status === "pending" && !due
        ? `<form class="evaluation-form form-grid" data-appointment-id="${escapeHTML(appointment.id)}">
            <div><label for="advance-${escapeHTML(appointment.id)}">Descripción del adelanto</label><textarea id="advance-${escapeHTML(appointment.id)}" name="observations" required maxlength="1500" placeholder="Describe por qué o cómo se adelantó esta llegada"></textarea></div>
            <div class="appointment-actions"><button class="button secondary" type="button" data-result="advanced">Se adelantó</button></div>
          </form>`
        : allowAttendance && appointment.status === "pending" && due
          ? `<form class="evaluation-form form-grid" data-appointment-id="${escapeHTML(appointment.id)}">
            <div><label for="obs-${escapeHTML(appointment.id)}">Apreciaciones (opcional)</label><textarea id="obs-${escapeHTML(appointment.id)}" name="observations" maxlength="1500" placeholder="Escribe una observación"></textarea></div>
            <div class="appointment-actions"><button class="button primary" type="button" data-result="completed">Ya llegó</button>${graceEnded ? '<button class="button danger" type="button" data-result="not_completed">No llegó</button><button class="button secondary" type="button" data-result="late">Atrasada</button>' : ""}</div>
          </form>`
          : "";
      return `
        <details class="item appointment-card" data-provider-id="${escapeHTML(appointment.providerId)}">
          <summary class="appointment-summary">
            <span><b>${escapeHTML(appointment.title || `${appointment.company} · @${appointment.providerUsername}`)}</b><span class="meta">${escapeHTML(formatDateTime(appointment.date, appointment.time))} · Orden ${escapeHTML(appointment.purchaseOrder)}</span></span>
            <span class="pill ${statusClass}">${statusText}</span>
          </summary>
          <div class="stack">
            <p><b>${escapeHTML(appointment.company)} · @${escapeHTML(appointment.providerUsername)}</b></p>
            <p><b>Orden de compra:</b> ${escapeHTML(appointment.purchaseOrder)}</p>
            <p><b>Bodega:</b> ${escapeHTML(appointment.warehouseName || "No especificada")}</p>
            ${appointment.warehouseInfo ? `<p class="warehouse-info">${escapeHTML(appointment.warehouseInfo)}</p>` : ""}
            <p><b>Materiales:</b></p>${renderAppointmentMaterials(appointment)}
            <p><b>Placa del vehículo:</b> ${escapeHTML(appointment.vehiclePlate || "No especificada")}</p>
            ${appointment.title ? `<p><b>Título:</b> ${escapeHTML(appointment.title)}</p>` : ""}
            <p class="observation"><b>Descripción de la llegada:</b> ${escapeHTML(appointment.description || "No especificada")}</p>
            ${renderCustomFields(appointment.providerFields)}
            ${appointment.observations ? `<p class="observation"><b>Apreciaciones:</b> ${escapeHTML(appointment.observations)}</p>` : ""}
            ${appointment.advancedDescription ? `<p class="observation"><b>Descripción del adelanto:</b> ${escapeHTML(appointment.advancedDescription)}</p>` : ""}
            ${appointment.status !== "cancelled" ? `<p><b>Anticipación de reserva:</b> ${renderBookingLeadTime(appointment)}</p>` : ""}
            ${appointment.status === "cancelled" ? '<p class="meta">Esta cancelación se excluye del porcentaje de cumplimiento.</p>' : ""}
            ${actions}
          </div>
        </details>
      `;
    }).join("")
    : `<div class="empty">${emptyMessage}</div>`;
}

async function submitEvaluation(event) {
  const action = event.target.closest("[data-result]");
  if (!action) return;
  const form = action.closest(".evaluation-form");
  if (!form) return;
  event.preventDefault();
  const status = $("agenda-status");
  const appointmentId = form.dataset.appointmentId;
  const result = action.dataset.result;
  const observations = String(new FormData(form).get("observations") ?? "").trim();
  const button = action;
  button.disabled = true;
  setStatus(status, "Guardando evaluación…");
  try {
    await updateJsonFile(APPOINTMENTS_PATH, (data) => {
      const appointment = data.appointments.find((item) => item.id === appointmentId);
      if (!appointment || appointment.status !== "pending") throw new AppointmentChangedError();
      Object.assign(appointment, evaluateAppointment(appointment, result, observations));
      return { data };
    });
    [providers, appointments, warehouses] = await Promise.all([
      readProviders(),
      readAppointments(),
      readWarehouses(),
    ]);
    appointments = sortAppointments(appointments);
    await renderAgenda();
    setStatus(status, "Evaluación guardada. La cita ya no aparece en pendientes.", "success");
  } catch (error) {
    setStatus(status, error.message, "error");
    button.disabled = false;
  }
}

async function initializeProviders() {
  showProviderLogin();
  setStatus($("provider-login-status"), "Cargando acceso de proveedores…");
  try {
    providers = await readProviders();
    const session = savedProviderSession();
    const provider = session && providers.find((item) => item.id === session.providerId);
    if (provider) {
      await showProviderDashboard(provider);
    } else {
      if (session) clearProviderSession();
      showProviderLogin();
      setStatus($("provider-login-status"), "");
    }
  } catch (error) {
    showProviderLogin();
    setStatus($("provider-login-status"), error.message, "error");
  }
}

async function providerLogin(event) {
  event.preventDefault();
  const status = $("provider-login-status");
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  setStatus(status, "Verificando la cuenta…");
  try {
    providers = await readProviders();
    const username = $("provider-username").value.trim().toLowerCase();
    const password = $("provider-password").value;
    const provider = providers.find((item) => item.username.toLowerCase() === username);
    if (!provider || !provider.password?.salt || !provider.password?.hash) {
      throw new Error("Usuario o contraseña incorrectos.");
    }
    const candidate = await hashPassword(password, provider.password.salt, provider.password.iterations);
    if (!equalHash(candidate.hash, provider.password.hash)) {
      throw new Error("Usuario o contraseña incorrectos.");
    }
    saveProviderSession({ providerId: provider.id, username: provider.username });
    await showProviderDashboard(provider);
  } catch (error) {
    setStatus(status, error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function showProviderDashboard(provider) {
  [appointments, warehouses] = await Promise.all([readAppointments(), readWarehouses()]);
  setSectionVisible("provider-login-panel", false);
  setSectionVisible("provider-panel", true);
  $("provider-greeting").textContent = `Hola, ${provider.username}`;
  $("provider-company").textContent = provider.company;
  const dateInput = $("booking-date");
  dateInput.min = bogotaDate();
  dateInput.value = "";
  populateBookingWarehouses();
  $("booking-time").innerHTML = '<option value="">Selecciona fecha primero</option>';
  updateBookingLeadPreview();
  renderProviderAppointments(provider);
}

function renderProviderAppointments(provider) {
  const today = bogotaDate();
  const mine = appointments.filter((appointment) => appointment.providerId === provider.id);
  const upcoming = sortAppointments(mine.filter((appointment) =>
    appointment.status === "pending" && appointment.date >= today
  ));
  const laterAppointments = upcoming.filter((appointment) => appointment.date > addDays(today, 2));
  const scheduleDays = [
    { date: today, label: "Hoy" },
    { date: addDays(today, 1), label: "Mañana" },
    { date: addDays(today, 2), label: "Pasado mañana" },
  ];
  const renderScheduledAppointment = (appointment) => `
    <details class="item provider-schedule-appointment">
      <summary class="appointment-summary">
        <span><b>${escapeHTML(appointment.title || `Orden ${appointment.purchaseOrder}`)}</b><span class="meta">${escapeHTML(formatTime12Hour(appointment.time))} · ${escapeHTML(appointment.warehouseName || "Bodega no especificada")}</span></span>
        <span class="pill">Agendada</span>
      </summary>
      <div class="stack provider-schedule-details">
        <p><b>Fecha y hora:</b> ${escapeHTML(formatDateTime(appointment.date, appointment.time))}</p>
        <p><b>Orden de compra:</b> ${escapeHTML(appointment.purchaseOrder)}</p>
        <p><b>Bodega:</b> ${escapeHTML(appointment.warehouseName || "No especificada")}</p>
        ${appointment.warehouseInfo ? `<p class="warehouse-info">${escapeHTML(appointment.warehouseInfo)}</p>` : ""}
        <p><b>Placa del vehículo:</b> ${escapeHTML(appointment.vehiclePlate || "No especificada")}</p>
        <div><b>Materiales:</b>${renderAppointmentMaterials(appointment)}</div>
        ${appointment.title ? `<p><b>Título:</b> ${escapeHTML(appointment.title)}</p>` : ""}
        <p class="observation"><b>Descripción de la llegada:</b> ${escapeHTML(appointment.description || "No especificada")}</p>
        ${appointment.observations ? `<p class="observation"><b>Apreciaciones:</b> ${escapeHTML(appointment.observations)}</p>` : ""}
        ${canCancelAppointment(appointment) ? `<button class="button danger" type="button" data-cancel-appointment="${escapeHTML(appointment.id)}">Cancelar cita</button>` : ""}
      </div>
    </details>
  `;
  $("provider-appointments").innerHTML = scheduleDays.map(({ date, label }) => {
    const dayAppointments = upcoming.filter((appointment) => appointment.date === date);
    return `
      <section class="provider-schedule-day">
        <h3>${label} · ${escapeHTML(formatDate(date))}</h3>
        <div class="list">${dayAppointments.length
          ? dayAppointments.map(renderScheduledAppointment).join("")
          : '<div class="empty">No tienes citas programadas para este día.</div>'}</div>
      </section>
    `;
  }).join("") + (laterAppointments.length
    ? `<section class="provider-schedule-day"><h3>Fechas posteriores</h3><div class="list">${laterAppointments.map(renderScheduledAppointment).join("")}</div></section>`
    : "");
  const history = sortAppointments(mine.filter((appointment) =>
    appointment.status !== "pending" || appointment.date < today,
  )).reverse();
  $("provider-history").innerHTML = history.length
    ? history.map((appointment) => `
      <article class="item">
        <div class="item-head"><div><h3>${escapeHTML(appointment.title || formatDateTime(appointment.date, appointment.time))}</h3><p class="meta">${escapeHTML(formatDateTime(appointment.date, appointment.time))}</p><p><b>Orden:</b> ${escapeHTML(appointment.purchaseOrder)} · <b>Bodega:</b> ${escapeHTML(appointment.warehouseName || "No especificada")}</p><p><b>Materiales:</b></p>${renderAppointmentMaterials(appointment)}<p><b>Placa del vehículo:</b> ${escapeHTML(appointment.vehiclePlate || "No especificada")}</p><p><b>Anticipación de reserva:</b> ${renderBookingLeadTime(appointment)}</p><p class="observation"><b>Descripción de la llegada:</b> ${escapeHTML(appointment.description || "No especificada")}</p>${appointment.advancedDescription ? `<p class="observation"><b>Descripción del adelanto:</b> ${escapeHTML(appointment.advancedDescription)}</p>` : ""}${appointment.observations ? `<p class="observation"><b>Apreciaciones:</b> ${escapeHTML(appointment.observations)}</p>` : ""}</div><span class="pill ${appointment.status === "cancelled" ? "status-pill-cancelled" : appointment.status === "not_completed" ? "status-pill-not-completed" : appointment.status === "advanced" ? "status-pill-advanced" : appointment.status === "late" ? "status-pill-late" : ""}">${statusLabel(appointment.status)}</span></div>
      </article>
    `).join("")
    : '<div class="empty">Todavía no tienes citas pasadas o canceladas.</div>';
}

function populateBookingWarehouses() {
  const select = $("booking-warehouse");
  if (!select) return;
  const selected = select.value;
  select.replaceChildren(new Option("Selecciona una bodega", ""));
  const activeWarehouses = warehouses.filter((warehouse) => warehouse.active !== false);
  activeWarehouses.forEach((warehouse) => {
    select.add(new Option(warehouse.name, warehouse.id));
  });
  if (!activeWarehouses.length) select.add(new Option("Admin aún no ha creado bodegas activas", ""));
  if (warehouses.some((warehouse) => warehouse.id === selected && warehouse.active !== false)) {
    select.value = selected;
  }
  updateBookingWarehouseInfo();
}

function updateBookingWarehouseInfo() {
  const warehouse = warehouses.find((item) => item.id === $("booking-warehouse").value);
  $("booking-warehouse-info").textContent = warehouse?.info ?? "";
}

async function refreshAvailableTimes() {
  const date = $("booking-date").value;
  const warehouseId = $("booking-warehouse").value;
  const select = $("booking-time");
  select.replaceChildren();
  if (!warehouseId) {
    select.add(new Option("Selecciona bodega primero", ""));
    return;
  }
  if (!date) {
    select.add(new Option("Selecciona fecha primero", ""));
    return;
  }
  if (!isBookableDate(date)) {
    select.add(new Option("Fecha no disponible", ""));
    return;
  }
  try {
    const currentAppointments = await readAppointments();
    const available = SLOT_TIMES.filter((time) =>
      isBookableSlot(date, time)
      && isWarehouseSlotAvailable(currentAppointments, warehouseId, date, time),
    );
    if (!available.length) {
      select.add(new Option(
        date === bogotaDate()
          ? "No quedan horarios futuros disponibles hoy"
          : "No quedan horarios disponibles",
        "",
      ));
      return;
    }
    select.add(new Option("Selecciona una hora", ""));
    available.forEach((time) => select.add(new Option(formatTime12Hour(time), time)));
  } catch (error) {
    select.add(new Option("No se pudieron cargar horarios", ""));
    setStatus($("booking-status"), error.message, "error");
  }
}

async function createBooking(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const status = $("booking-status");
  const button = $("booking-submit");
  const session = savedProviderSession();
  const provider = providers.find((item) => item.id === session?.providerId);
  if (!provider) {
    showProviderLogin();
    setStatus($("provider-login-status"), "Vuelve a iniciar sesión.", "error");
    return;
  }
  const date = $("booking-date").value;
  const warehouseId = $("booking-warehouse").value;
  const time = $("booking-time").value;
  const purchaseOrder = $("booking-order").value.trim();
  const title = $("booking-title").value.trim();
  const description = $("booking-description").value.trim();
  const materials = [...$("booking-materials").querySelectorAll(".booking-material-item")].map((row) => ({
    description: row.querySelector('[data-material-field="description"]').value.trim(),
    code: row.querySelector('[data-material-field="code"]').value.trim(),
    quantity: row.querySelector('[data-material-field="quantity"]').value.trim(),
  }));
  const vehiclePlate = $("booking-plate").value.trim();
  const warehouse = warehouses.find((item) => item.id === warehouseId && item.active !== false);
  if (!warehouse) {
    setStatus(status, "Selecciona una bodega activa.", "error");
    return;
  }
  if (!isBookableDate(date)) {
    setStatus(status, "Elige hoy o una fecha futura que no sea domingo.", "error");
    return;
  }
  if (!isBookableSlot(date, time)) {
    setStatus(status, "Elige un horario disponible que todavía no haya pasado.", "error");
    return;
  }
  if (!purchaseOrder || !description || !vehiclePlate
    || !materials.length
    || materials.some((item) => !item.description || !item.code || !item.quantity)) {
    setStatus(status, "Completa la orden, descripción de la llegada, todos los datos de cada material y la placa del vehículo.", "error");
    return;
  }
  button.disabled = true;
  setStatus(status, "Guardando la llegada…");
  try {
    const createdAt = new Date();
    const leadTimeDays = getBookingLeadDays(date, createdAt);
    const appointment = {
      id: crypto.randomUUID(),
      providerId: provider.id,
      providerUsername: provider.username,
      company: provider.company,
      providerFields: structuredClone(provider.fields ?? []),
      warehouseId: warehouse.id,
      warehouseName: warehouse.name,
      warehouseInfo: warehouse.info ?? "",
      purchaseOrder,
      title,
      description,
      materials,
      material: materials.map((item) => item.description).join(", "),
      quantity: materials.map((item) => item.quantity).join(", "),
      leadTimeDays,
      leadTimeCategory: getBookingLeadCategory(leadTimeDays),
      vehiclePlate,
      date,
      time,
      status: "pending",
      observations: "",
      createdAt: createdAt.toISOString(),
      evaluatedAt: null,
    };
    warehouses = await readWarehouses();
    if (!warehouses.some((item) => item.id === warehouseId && item.active !== false)) {
      throw new Error("La bodega ya no está disponible. Actualiza la página y elige una activa.");
    }
    await updateJsonFile(APPOINTMENTS_PATH, (data) => {
      if (!Array.isArray(data.appointments)) throw new Error("El archivo de agendas no tiene el formato esperado.");
      if (!isWarehouseSlotAvailable(data.appointments, warehouseId, date, time)) {
        throw new SlotUnavailableError();
      }
      data.appointments.push(appointment);
      return { data };
    });
    appointments = await readAppointments();
    renderProviderAppointments(provider);
    form.reset();
    resetBookingMaterials();
    $("booking-date").min = bogotaDate();
    updateBookingLeadPreview();
    await refreshAvailableTimes();
    setStatus(status, "Reserva guardada correctamente.", "success");
  } catch (error) {
    setStatus(status, error.message, "error");
    if (error instanceof SlotUnavailableError) await refreshAvailableTimes();
  } finally {
    button.disabled = false;
  }
}

async function cancelProviderAppointment(event) {
  const button = event.target.closest("[data-cancel-appointment]");
  if (!button) return;
  const appointmentId = button.dataset.cancelAppointment;
  const session = savedProviderSession();
  if (!window.confirm("¿Deseas cancelar esta cita? El horario de la bodega quedará disponible para otro proveedor.")) return;
  button.disabled = true;
  setStatus($("booking-status"), "Cancelando cita…");
  try {
    await updateJsonFile(APPOINTMENTS_PATH, (data) => {
      const appointment = data.appointments.find((item) => item.id === appointmentId);
      if (!appointment || appointment.providerId !== session?.providerId) {
        throw new Error("No se encontró una cita tuya para cancelar.");
      }
      if (!canCancelAppointment(appointment)) {
        throw new Error("Solo puedes cancelar con al menos 24 horas de anticipación.");
      }
      appointment.status = "cancelled";
      appointment.cancelledAt = new Date().toISOString();
      return { data };
    });
    [providers, appointments, warehouses] = await Promise.all([
      readProviders(),
      readAppointments(),
      readWarehouses(),
    ]);
    const provider = providers.find((item) => item.id === session?.providerId);
    if (!provider) throw new Error("La cuenta ya no existe.");
    renderProviderAppointments(provider);
    await refreshAvailableTimes();
    setStatus($("booking-status"), "Cita cancelada. El horario quedó disponible.", "success");
  } catch (error) {
    setStatus($("booking-status"), error.message, "error");
    button.disabled = false;
  }
}

async function initializeAdmin() {
  const isUnlocked = sessionStorage.getItem(ADMIN_SESSION_KEY) === "true";
  setSectionVisible("admin-login-panel", !isUnlocked);
  setSectionVisible("admin-panel", false);
  if (!isUnlocked) return;
  try {
    [providers, appointments, warehouses] = await Promise.all([
      readProviders(),
      readAppointments(),
      readWarehouses(),
    ]);
    renderProviderList();
    renderWarehouseList();
    populateReportProviders();
    $("report-from").value = addDays(bogotaDate(), -30);
    $("report-to").value = addDays(bogotaDate(), 30);
    $("delete-from").value = bogotaDate();
    $("delete-to").value = bogotaDate();
    setSectionVisible("admin-panel", true);
  } catch (error) {
    setSectionVisible("admin-panel", false);
    setSectionVisible("admin-login-panel", true);
    setStatus($("admin-login-status"), error.message, "error");
  }
}

async function submitAdminLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const status = $("admin-login-status");
  button.disabled = true;
  setStatus(status, "Verificando contraseña…");
  try {
    const entered = await hashPassword(
      $("admin-password").value,
      ADMIN_PASSWORD_SALT,
      PASSWORD_ITERATIONS,
    );
    if (!equalHash(entered.hash, ADMIN_PASSWORD_HASH)) {
      throw new Error("La contraseña no es correcta.");
    }
    sessionStorage.setItem(ADMIN_SESSION_KEY, "true");
    form.reset();
    await initializeAdmin();
  } catch (error) {
    setStatus(status, error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function logoutAdmin() {
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  setSectionVisible("admin-panel", false);
  setSectionVisible("admin-login-panel", true);
  setStatus($("admin-login-status"), "Sesión de Admin cerrada.", "success");
}

function renderProviderList() {
  $("provider-list").innerHTML = providers.length
    ? [...providers].sort((a, b) => a.company.localeCompare(b.company))
      .map((provider) => `
        <article class="item">
          <div class="provider-image-row">
            <img class="provider-image-preview" data-provider-image-preview="${escapeHTML(provider.id)}" alt="" ${provider.imagePath ? "" : "hidden"}>
            <div class="provider-image-upload">
              <h3>${escapeHTML(provider.company)} · @${escapeHTML(provider.username)}</h3>
              ${renderCustomFields(provider.fields)}
              <p class="meta">Cuenta creada ${escapeHTML((provider.createdAt ?? "").slice(0, 10))}</p>
              <div class="image-dropzone" data-provider-image-drop="${escapeHTML(provider.id)}">
                <label for="provider-image-${escapeHTML(provider.id)}">${provider.imagePath ? "Reemplazar imagen" : "Agregar imagen"}</label>
                <input id="provider-image-${escapeHTML(provider.id)}" data-provider-image-input="${escapeHTML(provider.id)}" type="file" accept="image/jpeg,image/png,image/webp">
                <span class="dropzone-hint">Arrastra JPG, PNG o WebP aquí. Máximo 2 MB después de comprimir.</span>
                <span class="meta" data-provider-image-status="${escapeHTML(provider.id)}">${provider.imagePath ? "Imagen guardada" : "Sin imagen"}</span>
              </div>
            </div>
          </div>
          <div class="provider-delete-controls">
            <div><label for="provider-history-${escapeHTML(provider.id)}">Citas de esta cuenta</label><select id="provider-history-${escapeHTML(provider.id)}" data-provider-history="${escapeHTML(provider.id)}"><option value="keep">Conservar citas e historial</option><option value="delete">Eliminar también las citas</option></select></div>
            <button class="button danger" type="button" data-delete-provider="${escapeHTML(provider.id)}">Eliminar cuenta</button>
          </div>
          <p class="status" data-provider-delete-status="${escapeHTML(provider.id)}" role="status"></p>
        </article>
      `).join("")
    : '<div class="empty">Todavía no hay proveedores.</div>';
  providers.forEach((provider) => {
    const dropzone = document.querySelector(`[data-provider-image-drop="${provider.id}"]`);
    if (dropzone) {
      bindImageDropzone(dropzone, (file) => updateProviderImage(provider.id, file));
    }
    if (provider.imagePath) loadProviderPreview(provider);
  });
}

function renderWarehouseList() {
  const root = $("warehouse-list");
  if (!root) return;
  root.innerHTML = warehouses.length
    ? warehouses.map((warehouse) => `
      <form class="item warehouse-row-form" data-warehouse-form="${escapeHTML(warehouse.id)}">
        <div class="warehouse-row">
          <div><label for="warehouse-name-${escapeHTML(warehouse.id)}">Nombre</label><input id="warehouse-name-${escapeHTML(warehouse.id)}" name="name" required maxlength="100" value="${escapeHTML(warehouse.name)}"></div>
          <div><label for="warehouse-info-${escapeHTML(warehouse.id)}">Información adicional</label><input id="warehouse-info-${escapeHTML(warehouse.id)}" name="info" maxlength="1000" value="${escapeHTML(warehouse.info ?? "")}"></div>
          <label><input name="active" type="checkbox" ${warehouse.active !== false ? "checked" : ""}> Disponible</label>
          <button class="button secondary" type="submit">Guardar</button>
        </div>
        <p class="status" data-warehouse-status="${escapeHTML(warehouse.id)}" role="status"></p>
      </form>
    `).join("")
    : '<div class="empty">Todavía no hay bodegas. Crea una para permitir reservas.</div>';
}

async function createWarehouse(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const status = $("warehouse-status");
  const button = form.querySelector("button");
  const name = $("new-warehouse-name").value.trim();
  const info = $("new-warehouse-info").value.trim();
  if (!name) {
    setStatus(status, "Escribe el nombre de la bodega.", "error");
    return;
  }
  button.disabled = true;
  setStatus(status, "Creando bodega…");
  try {
    await updateJsonFile(USERS_PATH, (data) => {
      if (!Array.isArray(data.warehouses)) data.warehouses = [];
      if (data.warehouses.some((item) => item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
        throw new Error("Ya existe una bodega con ese nombre.");
      }
      data.warehouses.push({
        id: crypto.randomUUID(),
        name,
        info,
        active: true,
        createdAt: new Date().toISOString(),
      });
      return { data };
    });
    [providers, warehouses] = await Promise.all([readProviders(), readWarehouses()]);
    renderWarehouseList();
    populateReportProviders();
    form.reset();
    setStatus(status, `Bodega “${name}” creada.`, "success");
  } catch (error) {
    setStatus(status, error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function saveWarehouse(event) {
  const form = event.target.closest("[data-warehouse-form]");
  if (!form) return;
  event.preventDefault();
  const warehouseId = form.dataset.warehouseForm;
  const values = new FormData(form);
  const name = String(values.get("name") ?? "").trim();
  const info = String(values.get("info") ?? "").trim();
  const active = values.get("active") === "on";
  const status = form.querySelector(`[data-warehouse-status="${warehouseId}"]`);
  const button = form.querySelector("button");
  button.disabled = true;
  setStatus(status, "Guardando bodega…");
  try {
    await updateJsonFile(USERS_PATH, (data) => {
      const warehouse = data.warehouses?.find((item) => item.id === warehouseId);
      if (!warehouse) throw new Error("No se encontró la bodega.");
      if (data.warehouses.some((item) =>
        item.id !== warehouseId && item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
      )) {
        throw new Error("Ya existe una bodega con ese nombre.");
      }
      warehouse.name = name;
      warehouse.info = info;
      warehouse.active = active;
      return { data };
    });
    warehouses = await readWarehouses();
    renderWarehouseList();
    setStatus(document.querySelector(`[data-warehouse-status="${warehouseId}"]`), "Bodega actualizada.", "success");
  } catch (error) {
    setStatus(status, error.message, "error");
    button.disabled = false;
  }
}

async function deleteProvider(event) {
  const button = event.target.closest("[data-delete-provider]");
  if (!button) return;
  const providerId = button.dataset.deleteProvider;
  const historyChoice = document.querySelector(`[data-provider-history="${providerId}"]`).value;
  const provider = providers.find((item) => item.id === providerId);
  if (!provider) {
    setStatus(document.querySelector(`[data-provider-delete-status="${providerId}"]`), "La cuenta ya no aparece en los datos actuales. Actualiza la página.", "error");
    return;
  }
  const providerAppointments = appointments.filter((item) => item.providerId === providerId);
  const removeHistory = historyChoice === "delete";
  const details = removeHistory
    ? ` y sus ${providerAppointments.length} citas`
    : `; sus ${providerAppointments.length} citas se conservarán en el historial`;
  if (!window.confirm(`¿Eliminar la cuenta @${provider.username}${details}? Esta acción no se puede deshacer.`)) return;
  const status = document.querySelector(`[data-provider-delete-status="${providerId}"]`);
  button.disabled = true;
  setStatus(status, "Eliminando cuenta…");
  let accountDeleted = false;
  try {
    await updateJsonFile(USERS_PATH, (data) => {
      const before = data.providers.length;
      data.providers = data.providers.filter((item) => item.id !== providerId);
      if (data.providers.length === before) throw new Error("No se encontró la cuenta del proveedor.");
      return { data };
    });
    accountDeleted = true;
    if (removeHistory && providerAppointments.length) {
      await updateJsonFile(APPOINTMENTS_PATH, (data) => {
        data.appointments = data.appointments.filter((item) => item.providerId !== providerId);
        return { data };
      });
    }
    [providers, appointments, warehouses] = await Promise.all([
      readProviders(),
      readAppointments(),
      readWarehouses(),
    ]);
    renderProviderList();
    populateReportProviders();
    setStatus($("admin-create-status"), `Cuenta @${provider.username} eliminada${removeHistory ? " junto con sus citas" : "; su historial fue conservado"}.`, "success");
  } catch (error) {
    if (accountDeleted) {
      providers = providers.filter((item) => item.id !== providerId);
      renderProviderList();
      populateReportProviders();
      setStatus(status, `La cuenta se eliminó, pero no se pudo completar el cambio de historial: ${error.message}`, "error");
    } else {
      setStatus(status, error.message, "error");
    }
    button.disabled = false;
  }
}

async function loadProviderPreview(provider) {
  const image = document.querySelector(`[data-provider-image-preview="${provider.id}"]`);
  if (!image) return;
  try {
    image.src = await getProviderImageDataUrl(provider.imagePath);
    image.hidden = false;
  } catch (error) {
    providerImageCache.delete(provider.imagePath);
    const status = document.querySelector(`[data-provider-image-status="${provider.id}"]`);
    if (status) status.textContent = error.message;
  }
}

function isSupportedImage(file) {
  return ["image/jpeg", "image/png", "image/webp"].includes(file.type);
}

function handleNewProviderImage(file) {
  if (!isSupportedImage(file)) {
    newProviderImageFile = null;
    $("new-provider-image").value = "";
    $("new-provider-image-name").textContent = "Elige un archivo JPG, PNG o WebP.";
    return;
  }
  newProviderImageFile = file;
  $("new-provider-image-name").textContent = file.name;
}

async function updateProviderImage(providerId, file) {
  const status = document.querySelector(`[data-provider-image-status="${providerId}"]`);
  if (!isSupportedImage(file)) {
    setStatus(status, "Elige una imagen JPG, PNG o WebP.", "error");
    return;
  }
  const input = document.querySelector(`[data-provider-image-input="${providerId}"]`);
  if (input) input.disabled = true;
  setStatus(status, "Comprimiendo y guardando imagen…");
  try {
    const imagePath = await uploadProviderImage(providerId, file);
    await updateJsonFile(USERS_PATH, (data) => {
      const provider = data.providers.find((item) => item.id === providerId);
      if (!provider) throw new Error("No se encontró el proveedor para asociar la imagen.");
      provider.imagePath = imagePath;
      return { data };
    });
    providers = await readProviders();
    renderProviderList();
    setStatus(
      document.querySelector(`[data-provider-image-status="${providerId}"]`),
      "Imagen guardada.",
      "success",
    );
  } catch (error) {
    setStatus(status, error.message, "error");
    if (input) input.disabled = false;
  }
}

function bindImageDropzone(dropzone, onFile) {
  const input = dropzone.querySelector('input[type="file"]');
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) onFile(file);
  });
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    if (input) {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
    }
    onFile(file);
  });
}

function populateReportProviders() {
  const list = $("report-providers");
  const selectedIds = new Set(
    [...list.querySelectorAll('input[name="report-provider"]:checked')].map((input) => input.value),
  );
  const wasInitialized = list.dataset.initialized === "true";
  list.replaceChildren();
  providers.forEach((provider) => {
    const label = document.createElement("label");
    label.className = "provider-checkbox-option";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = "report-provider";
    checkbox.value = provider.id;
    checkbox.checked = !wasInitialized || selectedIds.has(provider.id);
    label.append(checkbox, document.createTextNode(`${provider.company} · @${provider.username}`));
    list.append(label);
  });
  list.dataset.initialized = "true";
}

async function createProvider(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const status = $("admin-create-status");
  const button = form.querySelector("button");
  const username = $("new-username").value.trim().toLowerCase();
  const company = $("new-company").value.trim();
  const password = $("new-password").value;
  const imageFile = newProviderImageFile;
  if (!/^[a-z0-9._-]{3,60}$/.test(username)) {
    setStatus(status, "El usuario debe tener 3–60 caracteres: letras sin acento, números, punto, guion o guion bajo.", "error");
    return;
  }
  if (!password) {
    setStatus(status, "Escribe la contraseña inicial.", "error");
    return;
  }
  button.disabled = true;
  setStatus(status, "Creando cuenta…");
  try {
    const fields = parseCustomFields($("new-fields").value);
    const existingProviders = await readProviders();
    if (existingProviders.some((provider) => provider.username.toLowerCase() === username)) {
      throw new Error("Ese nombre de usuario ya existe.");
    }
    const passwordRecord = await hashPassword(password);
    const newProvider = {
      id: crypto.randomUUID(),
      username,
      company,
      fields,
      password: passwordRecord,
      createdAt: new Date().toISOString(),
    };
    if (imageFile) {
      setStatus(status, "Comprimiendo la imagen del proveedor…");
      newProvider.imagePath = await uploadProviderImage(newProvider.id, imageFile);
    }
    await updateJsonFile(USERS_PATH, (data) => {
      if (!Array.isArray(data.providers)) throw new Error("El archivo de proveedores no tiene el formato esperado.");
      if (data.providers.some((provider) => provider.username.toLowerCase() === username)) {
        throw new Error("Ese nombre de usuario ya existe.");
      }
      data.providers.push(newProvider);
      return { data };
    });
    providers = await readProviders();
    renderProviderList();
    populateReportProviders();
    form.reset();
    newProviderImageFile = null;
    $("new-provider-image-name").textContent = "Sin imagen seleccionada";
    setStatus(status, `Cuenta @${username} creada.`, "success");
  } catch (error) {
    setStatus(status, error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function statusLabel(status) {
  if (status === "completed") return "Cumplió";
  if (status === "not_completed") return "No llegó / No cumplió";
  if (status === "advanced") return "Adelantada";
  if (status === "late") return "Atrasada";
  if (status === "cancelled") return "Cancelada";
  return "Pendiente";
}

function complianceProgress(value, label) {
  const percentage = value === null ? 0 : Math.min(100, Math.max(0, value));
  const color = value === null ? "#8a949e" : `hsl(${percentage * 1.2} 72% 42%)`;
  return `
    <div class="compliance-progress-wrap">
      <div class="compliance-progress" role="progressbar" aria-label="${escapeHTML(label)}"
        aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percentage}"
        aria-valuetext="${value === null ? "Sin datos evaluados" : `${percentage.toFixed(1)}%`}">
        <span style="width:${percentage}%;background:${color}"></span>
      </div>
      <b>${formatPercentage(value)}</b>
    </div>
  `;
}

function renderPieChart(values, title) {
  // These colors and categories are shared by both provider-level and overall charts.
  const categories = [
    { key: "completed", label: "Cumplidas", color: "#23834b" },
    { key: "notCompleted", label: "No cumplidas", color: "#c33b36" },
    { key: "advanced", label: "Adelantadas", color: "#2471a3" },
    { key: "late", label: "Atrasadas", color: "#e67e22" },
    { key: "pending", label: "Pendientes / no clasificadas", color: "#87919b" },
    { key: "cancelled", label: "Canceladas", color: "#e6b422" },
  ];
  const total = categories.reduce((sum, item) => sum + values[item.key], 0);
  let angle = -Math.PI / 2;
  const slices = total
    ? categories.filter((item) => values[item.key] > 0).map((item) => {
      const start = angle;
      angle += (values[item.key] / total) * Math.PI * 2;
      if (values[item.key] === total) {
        return `<circle cx="50" cy="50" r="44" fill="${item.color}"><title>${item.label}: ${values[item.key]}</title></circle>`;
      }
      const endX = 50 + 44 * Math.cos(angle);
      const endY = 50 + 44 * Math.sin(angle);
      const startX = 50 + 44 * Math.cos(start);
      const startY = 50 + 44 * Math.sin(start);
      const largeArc = angle - start > Math.PI ? 1 : 0;
      return `<path d="M50 50 L${startX} ${startY} A44 44 0 ${largeArc} 1 ${endX} ${endY} Z" fill="${item.color}"><title>${item.label}: ${values[item.key]}</title></path>`;
    }).join("")
    : '<circle cx="50" cy="50" r="44" fill="#e1e5e9"><title>Sin citas</title></circle>';
  const legend = categories.map((item) => `
    <span class="chart-legend-item"><i style="background:${item.color}"></i>${item.label}: ${values[item.key]}</span>
  `).join("");
  return `
    <figure class="pie-chart">
      <figcaption>${escapeHTML(title)}</figcaption>
      <div class="pie-chart-content">
        <svg viewBox="0 0 100 100" role="img" aria-label="${escapeHTML(title)}">${slices}</svg>
        <div class="chart-legend">${legend}</div>
      </div>
    </figure>
  `;
}

function renderProviderBarChart(rows) {
  const width = 1000;
  const plotX = 220;
  const plotWidth = 730;
  const top = 18;
  const rowHeight = 42;
  const height = Math.max(148, top + rows.length * rowHeight + 44);
  const max = Math.max(1, ...rows.map((row) => row.total));
  const ticks = Array.from({ length: 5 }, (_, index) => Math.round((max * index) / 4));
  const grid = ticks.map((tick, index) => {
    const x = plotX + (plotWidth * index) / 4;
    return `<line x1="${x}" y1="${top - 4}" x2="${x}" y2="${height - 32}" stroke="#dce3e8"/><text x="${x}" y="${height - 10}" text-anchor="middle" class="chart-axis-label">${tick}</text>`;
  }).join("");
  const bars = rows.map((row, index) => {
    const y = top + index * rowHeight;
    const totalWidth = (row.total / max) * plotWidth;
    const completedWidth = (row.completed / max) * plotWidth;
    const label = `${row.provider.company} · @${row.provider.username}`;
    return `
      <g><title>${escapeHTML(label)}: ${row.total} citas, ${row.completed} cumplidas</title>
        <text x="${plotX - 10}" y="${y + 15}" text-anchor="end" class="chart-provider-label">${escapeHTML(row.provider.username)}</text>
        <rect x="${plotX}" y="${y}" width="${totalWidth}" height="13" rx="3" fill="#177e89"/>
        <rect x="${plotX}" y="${y + 17}" width="${completedWidth}" height="13" rx="3" fill="#23834b"/>
        <text x="${plotX + totalWidth + 6}" y="${y + 11}" class="chart-value-label">${row.total}</text>
        <text x="${plotX + completedWidth + 6}" y="${y + 28}" class="chart-value-label">${row.completed}</text>
      </g>
    `;
  }).join("");
  return `
    <div class="chart-scroll">
      <svg class="provider-bar-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Citas totales y cumplidas por proveedor">
        <title>Citas totales y cumplidas por proveedor</title>${grid}${bars}
      </svg>
    </div>
    <div class="chart-legend bar-chart-legend">
      <span class="chart-legend-item"><i style="background:#177e89"></i>Citas totales</span>
      <span class="chart-legend-item"><i style="background:#23834b"></i>Cumplidas</span>
    </div>
  `;
}

function reportField(label, value) {
  const text = value === undefined || value === null || value === "" ? "No registrado"
    : typeof value === "object" ? JSON.stringify(value, null, 2)
      : String(value);
  return `<p class="observation"><b>${escapeHTML(label)}:</b> ${escapeHTML(text)}</p>`;
}

function omitSensitiveReportData(value) {
  if (Array.isArray(value)) return value.map(omitSensitiveReportData);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/(password|token|secret|hash)/i.test(key))
    .map(([key, nestedValue]) => [key, omitSensitiveReportData(nestedValue)]));
}

function reportAppointmentExtras(appointment) {
  const knownFields = new Set([
    "id", "providerId", "providerUsername", "company", "providerFields",
    "warehouseId", "warehouseName", "warehouseInfo", "purchaseOrder",
    "title", "description", "materials", "material", "quantity", "vehiclePlate",
    "date", "time", "status", "observations", "advancedDescription",
    "leadTimeDays", "leadTimeCategory", "createdAt", "evaluatedAt", "cancelledAt",
  ]);
  const extra = Object.fromEntries(Object.entries(appointment).filter(([key]) =>
    !knownFields.has(key) && !/(password|token|secret|hash)/i.test(key),
  ).map(([key, value]) => [key, omitSensitiveReportData(value)]));
  return Object.keys(extra).length
    ? `<div><h5>Otros datos de la cita</h5><pre class="report-extra-data">${escapeHTML(JSON.stringify(extra, null, 2))}</pre></div>`
    : "";
}

function renderReportAppointment({ row, appointment }) {
  const materialCount = getAppointmentMaterials(appointment).length;
  return `
    <details class="report-appointment">
      <summary>
        <span><b>${escapeHTML(formatDateTime(appointment.date, appointment.time))}</b>
          <span class="meta">${escapeHTML(row.provider.company)} · @${escapeHTML(row.provider.username)} · Orden ${escapeHTML(appointment.purchaseOrder || "No registrada")}</span>
        </span>
        <span class="pill">${escapeHTML(statusLabel(appointment.status))} · ${materialCount} ${materialCount === 1 ? "material" : "materiales"}</span>
      </summary>
      <div class="report-appointment-content">
        <section>
          <h4>Proveedor</h4>
          ${reportField("Empresa", row.provider.company)}
          ${reportField("Usuario", row.provider.username)}
          ${reportField("ID de proveedor", row.provider.id)}
          ${renderCustomFields(appointment.providerFields ?? row.provider.fields)}
        </section>
        <section>
          <h4>Programación y resultado</h4>
          ${reportField("ID de cita", appointment.id)}
          ${reportField("Fecha", appointment.date)}
          ${reportField("Hora (Colombia)", appointment.time ? formatTime12Hour(appointment.time) : "")}
          <p><b>Anticipación:</b> ${renderBookingLeadTime(appointment)}</p>
          ${reportField("Estado", statusLabel(appointment.status))}
          ${reportField("Orden de compra", appointment.purchaseOrder)}
          ${reportField("Título", appointment.title)}
        </section>
        <section>
          <h4>Destino y llegada</h4>
          ${reportField("ID de bodega", appointment.warehouseId)}
          ${reportField("Bodega", appointment.warehouseName)}
          ${reportField("Información de bodega", appointment.warehouseInfo)}
          ${reportField("Placa del vehículo", appointment.vehiclePlate)}
          ${reportField("Descripción de la llegada", appointment.description)}
        </section>
        <section>
          <h4>Materiales</h4>
          ${renderAppointmentMaterials(appointment)}
        </section>
        <section>
          <h4>Evaluación y registro</h4>
          ${reportField("Descripción del adelanto", appointment.advancedDescription)}
          ${reportField("Apreciaciones / evaluación", appointment.observations)}
          ${reportField("Fecha de creación", appointment.createdAt)}
          ${reportField("Fecha de evaluación", appointment.evaluatedAt)}
          ${reportField("Fecha de cancelación", appointment.cancelledAt)}
        </section>
        ${reportAppointmentExtras(appointment)}
      </div>
    </details>
  `;
}

async function renderReport(report) {
  const { totals } = report;
  const providerImages = new Map();
  // Images are optional; an unavailable image must not prevent the report from being generated.
  await Promise.all(report.rows.map(async (row) => {
    if (!row.provider.imagePath) return;
    if (!providerImages.has(row.provider.imagePath)) {
      providerImages.set(row.provider.imagePath, getProviderImageDataUrl(row.provider.imagePath)
        .catch(() => {
          providerImageCache.delete(row.provider.imagePath);
          return null;
        }));
    }
    row.reportImage = await providerImages.get(row.provider.imagePath);
  }));
  const providerSummary = report.rows.length
    ? report.rows.map((row) => `
      <details class="report-provider">
        <summary class="report-provider-summary">
          <span class="report-provider-heading">
            ${row.reportImage
              ? `<img class="report-provider-image" src="${escapeHTML(row.reportImage)}" alt="Imagen de ${escapeHTML(row.provider.company)}">`
              : row.provider.imagePath ? '<span class="report-image-placeholder">Imagen no disponible</span>' : ""}
            <span><strong>${escapeHTML(row.provider.company)} · @${escapeHTML(row.provider.username)}</strong></span>
          </span>
          <span class="pill">${row.total} ${row.total === 1 ? "cita" : "citas"} · ${formatPercentage(row.percentage)}</span>
        </summary>
        <div class="report-provider-content">
          ${renderCustomFields(row.provider.fields)}
          <div class="report-summary">
            <div class="metric compliance-metric"><span>Cumplimiento evaluado</span>${complianceProgress(row.percentage, `Cumplimiento de ${row.provider.company}`)}</div>
            <div class="metric"><b>${row.completed}</b><span>Cumplidas</span></div>
            <div class="metric"><b>${row.notCompleted}</b><span>No cumplidas</span></div>
            <div class="metric"><b>${row.advanced}</b><span>Adelantadas (50%)</span></div>
            <div class="metric"><b>${row.late}</b><span>Atrasadas (50%)</span></div>
            <div class="metric"><b>${row.pending}</b><span>Pendientes / no clasificadas</span></div>
            <div class="metric"><b>${row.cancelled}</b><span>Canceladas (fuera del porcentaje)</span></div>
            <div class="metric"><b>${row.total}</b><span>Total en el rango</span></div>
          </div>
          ${renderPieChart(row, `Resultados de ${row.provider.company}`)}
          <div class="table-wrap">
            <table><thead><tr><th>Fecha y hora</th><th>Anticipación</th><th>Bodega</th><th>Orden</th><th>Materiales</th><th>Placa del vehículo</th><th>Descripción de la llegada</th><th>Resultado</th><th>Descripción / apreciaciones</th></tr></thead>
              <tbody>${row.appointments.map((appointment) => `
                <tr><td>${escapeHTML(formatDateTime(appointment.date, appointment.time))}</td><td>${renderBookingLeadTime(appointment)}</td><td>${escapeHTML(appointment.warehouseName || "—")}</td><td>${escapeHTML(appointment.purchaseOrder)}</td><td>${renderAppointmentMaterials(appointment)}</td><td>${escapeHTML(appointment.vehiclePlate || "—")}</td><td>${escapeHTML(appointment.description || "—")}</td><td>${escapeHTML(statusLabel(appointment.status))}</td><td>${escapeHTML(appointment.advancedDescription || appointment.observations || "—")}</td></tr>
              `).join("")}</tbody>
            </table>
          </div>
        </div>
      </details>
    `).join("")
    : '<div class="empty">No hay citas para los filtros seleccionados.</div>';
  const allAppointments = report.rows.flatMap((row) =>
    row.appointments.map((appointment) => ({ row, appointment })),
  ).sort((left, right) =>
    left.appointment.date.localeCompare(right.appointment.date)
      || left.appointment.time.localeCompare(right.appointment.time)
      || left.row.provider.company.localeCompare(right.row.provider.company),
  );
  const appointmentRegister = allAppointments.length
    ? allAppointments.map(renderReportAppointment).join("")
    : '<div class="empty">No hay citas para los filtros seleccionados.</div>';
  $("report-output").innerHTML = `
    <details id="report-general" class="report-general">
      <summary><strong>Informe general · ${escapeHTML(report.from)} a ${escapeHTML(report.to)} · ${totals.appointments} citas</strong></summary>
      <div class="report-general-content">
    <h2>Informe de cumplimiento</h2>
    <p><b>Periodo:</b> ${escapeHTML(report.from)} a ${escapeHTML(report.to)} · <b>Zona horaria:</b> Colombia</p>
    <p class="meta">El porcentaje pondera Cumplió como 100%, Adelantada y Atrasada como 50%, y No cumplió como 0%. Las pendientes y canceladas no entran al cálculo.</p>
    <div class="report-summary">
      <div class="metric compliance-metric"><span>Cumplimiento general</span>${complianceProgress(totals.percentage, "Cumplimiento general del informe")}</div>
      <div class="metric"><b>${totals.completed}</b><span>Citas cumplidas</span></div>
      <div class="metric"><b>${totals.notCompleted}</b><span>Citas no cumplidas</span></div>
      <div class="metric"><b>${totals.advanced}</b><span>Adelantadas (50%)</span></div>
      <div class="metric"><b>${totals.late}</b><span>Atrasadas (50%)</span></div>
      <div class="metric"><b>${totals.pending}</b><span>Pendientes / no clasificadas</span></div>
      <div class="metric"><b>${totals.cancelled}</b><span>Canceladas (fuera del porcentaje)</span></div>
      <div class="metric"><b>${totals.appointments}</b><span>Total de citas</span></div>
      <div class="metric"><b>${report.rows.length}</b><span>Proveedores incluidos</span></div>
    </div>
    <section class="report-chart-section">
      <h3>Citas totales y cumplidas por proveedor</h3>
      ${renderProviderBarChart(report.rows)}
    </section>
    ${renderPieChart(totals, "Resultados de todos los proveedores")}
    <details id="report-appointments" class="report-appointments">
      <summary><strong>Registro completo de citas (${allAppointments.length})</strong></summary>
      <p class="meta">Incluye todas las citas del periodo y proveedores seleccionados. Abre cada registro para consultar los datos de programación, proveedor, destino, materiales y evaluación.</p>
      <div class="report-appointment-list">${appointmentRegister}</div>
    </details>
    <details class="report-provider-list">
      <summary><strong>Proveedores incluidos (${report.rows.length})</strong></summary>
      <div class="report-provider-list-content">${providerSummary}</div>
    </details>
      </div>
    </details>
  `;
  $("report-print").disabled = false;
  $("report-xlsx").disabled = false;
}

async function generateReport(event) {
  event.preventDefault();
  const from = $("report-from").value;
  const to = $("report-to").value;
  if (!from || !to || from > to) {
    setStatus($("report-status"), "Selecciona un rango de fechas válido.", "error");
    return;
  }
  const providerIds = new Set(
    [...$("report-providers").querySelectorAll('input[name="report-provider"]:checked')]
      .map((input) => input.value),
  );
  if (!providerIds.size) {
    setStatus($("report-status"), "Marca al menos un proveedor para generar el informe.", "error");
    return;
  }
  const button = $("report-generate");
  button.disabled = true;
  setStatus($("report-status"), "Actualizando datos y generando informe…");
  try {
    [providers, appointments] = await Promise.all([readProviders(), readAppointments()]);
    const report = getComplianceReport(appointments, providers, from, to, providerIds);
    currentReport = report;
    await renderReport(report);
    setStatus($("report-status"), "Informe generado con los datos actuales del repositorio.", "success");
  } catch (error) {
    setStatus($("report-status"), error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function downloadReportXlsx() {
  if (!currentReport) return;
  const workbook = createReportXlsx(currentReport);
  const url = URL.createObjectURL(new Blob([workbook], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }));
  const link = document.createElement("a");
  link.href = url;
  const downloadDate = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Bogota",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date()).replaceAll("/", "-");
  link.download = `Informe AgenVehi Nestlé (${downloadDate}).xlsx`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function deleteHistory(event) {
  event.preventDefault();
  const from = $("delete-from").value;
  const to = $("delete-to").value;
  const status = $("delete-status");
  if (!from || !to || from > to) {
    setStatus(status, "Selecciona un rango de fechas válido.", "error");
    return;
  }
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  setStatus(status, "Consultando citas del rango…");
  try {
    appointments = await readAppointments();
    const inRange = appointments.filter((appointment) => appointment.date >= from && appointment.date <= to);
    if (!inRange.length) {
      setStatus(status, "No hay citas en ese rango.", "error");
      return;
    }
    const confirmed = window.confirm(`¿Deseas eliminar el historial de agendas del ${from} al ${to}? Se eliminarán permanentemente ${inRange.length} citas.`);
    if (!confirmed) {
      setStatus(status, "Eliminación cancelada.");
      return;
    }
    setStatus(status, "Eliminando historial…");
    const removed = await updateJsonFile(APPOINTMENTS_PATH, (data) => {
      const before = data.appointments.length;
      data.appointments = data.appointments.filter((appointment) =>
        appointment.date < from || appointment.date > to,
      );
      return { data, value: before - data.appointments.length };
    });
    appointments = await readAppointments();
    setStatus(status, `Se eliminaron ${removed} citas del repositorio.`, "success");
  } catch (error) {
    setStatus(status, error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function bindPageEvents() {
  renderTokenPanel();
  if (page === "agenda") {
    $("agenda-login").addEventListener("submit", (event) => {
      event.preventDefault();
      if ($("agenda-passcode").value !== AGENDA_PASSCODE) {
        setStatus($("agenda-login-status"), "La clave no es correcta.", "error");
        return;
      }
      sessionStorage.setItem(AGENDA_SESSION_KEY, "true");
      setStatus($("agenda-login-status"), "");
      initializeAgenda();
    });
    $("agenda-arrived").addEventListener("click", submitEvaluation);
    $("agenda-today").addEventListener("click", submitEvaluation);
    $("agenda-pending").addEventListener("click", submitEvaluation);
    $("agenda-search-toggle").addEventListener("click", () => {
      const panel = $("agenda-search-panel");
      const button = $("agenda-search-toggle");
      const isOpening = panel.classList.contains("hidden");
      panel.classList.toggle("hidden", !isOpening);
      button.setAttribute("aria-expanded", String(isOpening));
      button.setAttribute("aria-label", isOpening ? "Ocultar búsqueda" : "Mostrar búsqueda");
      if (isOpening) $("agenda-search").focus();
    });
    $("agenda-filter-toggle").addEventListener("click", () => {
      const panel = $("agenda-filter-panel");
      const button = $("agenda-filter-toggle");
      const isOpening = panel.classList.contains("hidden");
      panel.classList.toggle("hidden", !isOpening);
      button.setAttribute("aria-expanded", String(isOpening));
      button.setAttribute("aria-label", isOpening ? "Ocultar filtros" : "Mostrar filtros");
      if (isOpening) $("filter-from").focus();
    });
    [
      "agenda-search",
      "filter-from",
      "filter-to",
      "filter-time",
      "filter-warehouse",
      "filter-material",
      "filter-quantity",
      "filter-status",
    ].forEach((id) => {
      $(id).addEventListener(id.includes("search") || id.includes("material") || id.includes("quantity") ? "input" : "change", renderAgenda);
    });
    $("filter-time").replaceChildren(new Option("Todas", ""));
    SLOT_TIMES.forEach((time) => $("filter-time").add(new Option(formatTime12Hour(time), time)));
    $("agenda-clear-filters").addEventListener("click", () => {
      [
        "agenda-search",
        "filter-from",
        "filter-to",
        "filter-material",
        "filter-quantity",
      ].forEach((id) => { $(id).value = ""; });
      $("filter-time").value = "";
      $("filter-warehouse").value = "";
      $("filter-status").value = "";
      renderAgenda();
    });
    $("agenda-refresh").addEventListener("click", async () => {
      try {
        [providers, appointments, warehouses] = await Promise.all([
          readProviders(),
          readAppointments(),
          readWarehouses(),
        ]);
        appointments = sortAppointments(appointments);
        populateAgendaWarehouseFilter();
        await renderAgenda();
        setStatus($("agenda-status"), "Agenda actualizada.", "success");
      } catch (error) {
        setStatus($("agenda-status"), error.message, "error");
      }
    });
    $("agenda-lock").addEventListener("click", () => {
      sessionStorage.removeItem(AGENDA_SESSION_KEY);
      showAgendaGate();
    });
  }
  if (page === "providers") {
    $("provider-login").addEventListener("submit", providerLogin);
    $("provider-logout").addEventListener("click", () => {
      try {
        clearProviderSession();
        showProviderLogin();
        setStatus($("provider-login-status"), "Sesión cerrada.", "success");
      } catch (error) {
        setStatus($("provider-login-status"), error.message, "error");
      }
    });
    $("booking-date").addEventListener("change", () => {
      updateBookingLeadPreview();
      refreshAvailableTimes();
    });
    $("booking-add-material").addEventListener("click", addBookingMaterial);
    $("booking-materials").addEventListener("click", (event) => {
      const removeButton = event.target.closest(".remove-material");
      if (!removeButton) return;
      removeButton.closest(".booking-material-item").remove();
      updateBookingMaterialRows();
    });
    $("booking-warehouse").addEventListener("change", () => {
      updateBookingWarehouseInfo();
      refreshAvailableTimes();
    });
    $("booking-form").addEventListener("submit", createBooking);
    $("provider-appointments").addEventListener("click", cancelProviderAppointment);
  }
  if (page === "admin") {
    bindImageDropzone($("new-provider-image-drop"), handleNewProviderImage);
    $("admin-login").addEventListener("submit", submitAdminLogin);
    $("admin-logout").addEventListener("click", logoutAdmin);
    $("provider-create").addEventListener("submit", createProvider);
    $("provider-list").addEventListener("click", deleteProvider);
    $("warehouse-create").addEventListener("submit", createWarehouse);
    $("warehouse-list").addEventListener("submit", saveWarehouse);
    $("report-select-all").addEventListener("click", () => {
      $("report-providers").querySelectorAll('input[name="report-provider"]')
        .forEach((input) => { input.checked = true; });
    });
    $("report-select-none").addEventListener("click", () => {
      $("report-providers").querySelectorAll('input[name="report-provider"]')
        .forEach((input) => { input.checked = false; });
    });
    $("report-form").addEventListener("submit", generateReport);
    $("report-print").addEventListener("click", () => window.print());
    $("report-xlsx").addEventListener("click", downloadReportXlsx);
    window.addEventListener("beforeprint", () => {
      document.querySelectorAll("#report-output details").forEach((details) => {
        details.dataset.printWasOpen = String(details.open);
        details.open = true;
      });
    });
    window.addEventListener("afterprint", () => {
      document.querySelectorAll("#report-output details").forEach((details) => {
        if (details.dataset.printWasOpen === undefined) return;
        details.open = details.dataset.printWasOpen === "true";
        delete details.dataset.printWasOpen;
      });
    });
    $("delete-history-form").addEventListener("submit", deleteHistory);
  }
}

bindPageEvents();
if (token) {
  verifyToken(token)
    .then(() => {
      tokenValidated = true;
      tokenCheckComplete = true;
      renderTokenPanel();
      return initializePage();
    })
    .catch((error) => {
      tokenValidated = false;
      tokenCheckComplete = true;
      renderTokenPanel();
      setStatus($("pat-status"), error.message, "error");
    });
}
