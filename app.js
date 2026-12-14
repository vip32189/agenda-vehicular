import {
  SLOT_TIMES,
  addDays,
  bogotaDate,
  firstBookableDate,
  formatTime12Hour,
  formatPercentage,
  getComplianceReport,
  isAppointmentDue,
  isBookableDate,
  normalizeGitHubToken,
  sortAppointments,
} from "./domain.js";

const OWNER = "vip32189";
const DATA_REPO = "BUGALAGRANDE";
const BRANCH = "main";
const TOKEN_KEY = "agendaVehicular.githubPat";
const PROVIDER_SESSION_KEY = "agendaVehicular.providerSession";
const AGENDA_SESSION_KEY = "agendaVehicular.agendaUnlocked";
const ADMIN_SESSION_KEY = "agendaVehicular.adminUnlocked";
const USERS_PATH = "data/users.json";
const APPOINTMENTS_PATH = "data/appointments.json";
const PASSWORD_ITERATIONS = 210_000;
const AGENDA_PASSCODE = "nestle123";
const ADMIN_PASSWORD_SALT = "FfYgscDNmCyzZ+CrkKZjNQ==";
const ADMIN_PASSWORD_HASH = "W1PoL8BgauICWYwGLuY04SW2O7NsltRISAV1dUhFxag=";
const API_ROOT = `https://api.github.com/repos/${OWNER}/${DATA_REPO}/contents`;
const page = document.body.dataset.page;
const $ = (id) => document.getElementById(id);
let token = loadSavedToken();
let tokenValidated = false;
let tokenCheckComplete = !token;
let providers = [];
let appointments = [];
let agendaRefreshTimer = null;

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
    appointments = sortAppointments(await readAppointments());
    if (sessionStorage.getItem(AGENDA_SESSION_KEY) === "true") {
      setSectionVisible("agenda-gate", false);
      setSectionVisible("agenda-panel", true);
      renderAgenda();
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
        appointments = sortAppointments(await readAppointments());
        renderAgenda();
      } catch (error) {
        setStatus($("agenda-status"), error.message, "error");
      }
    }, 30_000);
  }
}

function renderAgenda() {
  const pending = appointments.filter((appointment) =>
    appointment.status === "pending" && !isAppointmentDue(appointment),
  );
  const arrived = appointments.filter((appointment) =>
    appointment.status === "pending" && isAppointmentDue(appointment),
  );
  const evaluated = appointments.filter((appointment) => appointment.status !== "pending");
  $("agenda-arrived").innerHTML = arrived.length
    ? arrived.map((appointment) => `
      <details class="item appointment-card">
        <summary class="appointment-summary">
          <span><b>${escapeHTML(appointment.title || `${appointment.company} · @${appointment.providerUsername}`)}</b><span class="meta">${escapeHTML(formatDateTime(appointment.date, appointment.time))} · Orden ${escapeHTML(appointment.purchaseOrder)}</span></span>
          <span class="pill">Ya llegó la hora</span>
        </summary>
        <div class="stack">
          <p><b>${escapeHTML(appointment.company)} · @${escapeHTML(appointment.providerUsername)}</b></p>
          <p><b>Orden de compra:</b> ${escapeHTML(appointment.purchaseOrder)}</p>
          ${appointment.title ? `<p><b>Título:</b> ${escapeHTML(appointment.title)}</p>` : ""}
          ${appointment.description ? `<p class="observation"><b>Descripción:</b> ${escapeHTML(appointment.description)}</p>` : ""}
          ${renderCustomFields(appointment.providerFields)}
          <form class="evaluation-form form-grid" data-appointment-id="${escapeHTML(appointment.id)}">
            <div class="inline-choice">
              <label><input type="radio" name="result" value="completed" required> Cumplió</label>
              <label><input type="radio" name="result" value="not_completed" required> No cumplió</label>
            </div>
            <div><label for="obs-${escapeHTML(appointment.id)}">Observaciones</label><textarea id="obs-${escapeHTML(appointment.id)}" name="observations" maxlength="1500" placeholder="Escribe observaciones si hace falta"></textarea></div>
            <button class="button primary">Enviar evaluación</button>
          </form>
        </div>
      </details>
    `).join("")
    : '<div class="empty">No hay llegadas que hayan alcanzado su fecha y hora.</div>';
  $("agenda-pending").innerHTML = pending.length
    ? pending.map((appointment) => `
      <details class="item appointment-card">
        <summary class="appointment-summary">
          <span><b>${escapeHTML(appointment.title || `${appointment.company} · @${appointment.providerUsername}`)}</b><span class="meta">${escapeHTML(formatDateTime(appointment.date, appointment.time))} · Orden ${escapeHTML(appointment.purchaseOrder)}</span></span>
          <span class="pill">Pendiente</span>
        </summary>
        <div class="stack">
          <p><b>${escapeHTML(appointment.company)} · @${escapeHTML(appointment.providerUsername)}</b></p>
          <p><b>Orden de compra:</b> ${escapeHTML(appointment.purchaseOrder)}</p>
          ${appointment.title ? `<p><b>Título:</b> ${escapeHTML(appointment.title)}</p>` : ""}
          ${appointment.description ? `<p class="observation"><b>Descripción:</b> ${escapeHTML(appointment.description)}</p>` : ""}
          ${renderCustomFields(appointment.providerFields)}
        </div>
      </details>
    `).join("")
    : '<div class="empty">No hay llegadas futuras pendientes.</div>';
  $("agenda-history").innerHTML = evaluated.length
    ? evaluated.map((appointment) => `
      <details class="item appointment-card">
        <summary class="appointment-summary">
          <span><b>${escapeHTML(appointment.title || `${appointment.company} · @${appointment.providerUsername}`)}</b><span class="meta">${escapeHTML(formatDateTime(appointment.date, appointment.time))} · Orden ${escapeHTML(appointment.purchaseOrder)}</span></span>
          <span class="pill">${appointment.status === "completed" ? "Cumplió" : "No cumplió"}</span>
        </summary>
        <div class="stack">
          <p><b>${escapeHTML(appointment.company)} · @${escapeHTML(appointment.providerUsername)}</b></p>
          <p><b>Orden de compra:</b> ${escapeHTML(appointment.purchaseOrder)}</p>
          ${appointment.title ? `<p><b>Título:</b> ${escapeHTML(appointment.title)}</p>` : ""}
          ${appointment.description ? `<p class="observation"><b>Descripción:</b> ${escapeHTML(appointment.description)}</p>` : ""}
          ${renderCustomFields(appointment.providerFields)}
          ${appointment.observations ? `<p class="observation"><b>Observaciones:</b> ${escapeHTML(appointment.observations)}</p>` : ""}
        </div>
      </details>
    `).join("")
    : '<div class="empty">Todavía no hay citas evaluadas.</div>';
}

async function submitEvaluation(event) {
  const form = event.target.closest(".evaluation-form");
  if (!form) return;
  event.preventDefault();
  const status = $("agenda-status");
  const appointmentId = form.dataset.appointmentId;
  const result = new FormData(form).get("result");
  const observations = String(new FormData(form).get("observations") ?? "").trim();
  const button = form.querySelector("button");
  if (!["completed", "not_completed"].includes(result)) {
    setStatus(status, "Selecciona Cumplió o No cumplió.", "error");
    return;
  }
  button.disabled = true;
  setStatus(status, "Guardando evaluación…");
  try {
    await updateJsonFile(APPOINTMENTS_PATH, (data) => {
      const appointment = data.appointments.find((item) => item.id === appointmentId);
      if (!appointment || appointment.status !== "pending") throw new AppointmentChangedError();
      if (!isAppointmentDue(appointment)) {
        throw new Error("Esta llegada todavía no alcanzó su fecha y hora.");
      }
      appointment.status = result;
      appointment.observations = observations;
      appointment.evaluatedAt = new Date().toISOString();
      return { data };
    });
    appointments = sortAppointments(await readAppointments());
    renderAgenda();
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
  appointments = await readAppointments();
  setSectionVisible("provider-login-panel", false);
  setSectionVisible("provider-panel", true);
  $("provider-greeting").textContent = `Hola, ${provider.username}`;
  $("provider-company").textContent = provider.company;
  const dateInput = $("booking-date");
  dateInput.min = firstBookableDate();
  dateInput.value = "";
  $("booking-time").innerHTML = '<option value="">Selecciona fecha primero</option>';
  renderProviderAppointments(provider);
}

function renderProviderAppointments(provider) {
  const upcoming = sortAppointments(appointments.filter((appointment) =>
    appointment.providerId === provider.id && appointment.date >= bogotaDate(),
  ));
  $("provider-appointments").innerHTML = upcoming.length
    ? upcoming.map((appointment) => `
      <article class="item">
        <div class="item-head"><div><h3>${escapeHTML(appointment.title || formatDateTime(appointment.date, appointment.time))}</h3><p class="meta">${escapeHTML(formatDateTime(appointment.date, appointment.time))}</p><p><b>Orden de compra:</b> ${escapeHTML(appointment.purchaseOrder)}</p>${appointment.description ? `<p class="observation"><b>Descripción:</b> ${escapeHTML(appointment.description)}</p>` : ""}</div><span class="pill">${appointment.status === "pending" ? "Agendada" : appointment.status === "completed" ? "Cumplió" : "No cumplió"}</span></div>
      </article>
    `).join("")
    : '<div class="empty">No tienes próximas llegadas agendadas.</div>';
}

async function refreshAvailableTimes() {
  const date = $("booking-date").value;
  const select = $("booking-time");
  select.replaceChildren();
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
    const occupied = new Set(currentAppointments
      .filter((appointment) => appointment.date === date)
      .map((appointment) => appointment.time));
    const available = SLOT_TIMES.filter((time) => !occupied.has(time));
    if (!available.length) {
      select.add(new Option("No quedan horarios disponibles", ""));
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
  const button = form.querySelector("button");
  const session = savedProviderSession();
  const provider = providers.find((item) => item.id === session?.providerId);
  if (!provider) {
    showProviderLogin();
    setStatus($("provider-login-status"), "Vuelve a iniciar sesión.", "error");
    return;
  }
  const date = $("booking-date").value;
  const time = $("booking-time").value;
  const purchaseOrder = $("booking-order").value.trim();
  const title = $("booking-title").value.trim();
  const description = $("booking-description").value.trim();
  if (!isBookableDate(date)) {
    setStatus(status, "Elige una fecha desde dentro de 7 días y que no sea domingo.", "error");
    return;
  }
  if (!SLOT_TIMES.includes(time)) {
    setStatus(status, "Elige uno de los horarios disponibles.", "error");
    return;
  }
  if (!purchaseOrder) {
    setStatus(status, "Escribe la orden de compra.", "error");
    return;
  }
  button.disabled = true;
  setStatus(status, "Guardando la llegada…");
  try {
    const appointment = {
      id: crypto.randomUUID(),
      providerId: provider.id,
      providerUsername: provider.username,
      company: provider.company,
      providerFields: structuredClone(provider.fields ?? []),
      purchaseOrder,
      title,
      description,
      date,
      time,
      status: "pending",
      observations: "",
      createdAt: new Date().toISOString(),
      evaluatedAt: null,
    };
    await updateJsonFile(APPOINTMENTS_PATH, (data) => {
      if (!Array.isArray(data.appointments)) throw new Error("El archivo de agendas no tiene el formato esperado.");
      if (data.appointments.some((item) => item.date === date && item.time === time)) {
        throw new SlotUnavailableError();
      }
      data.appointments.push(appointment);
      return { data };
    });
    appointments = await readAppointments();
    renderProviderAppointments(provider);
    form.reset();
    $("booking-date").min = firstBookableDate();
    await refreshAvailableTimes();
    setStatus(status, "Reserva guardada correctamente.", "success");
  } catch (error) {
    setStatus(status, error.message, "error");
    if (error instanceof SlotUnavailableError) await refreshAvailableTimes();
  } finally {
    button.disabled = false;
  }
}

async function initializeAdmin() {
  const isUnlocked = sessionStorage.getItem(ADMIN_SESSION_KEY) === "true";
  setSectionVisible("admin-login-panel", !isUnlocked);
  setSectionVisible("admin-panel", false);
  if (!isUnlocked) return;
  try {
    [providers, appointments] = await Promise.all([readProviders(), readAppointments()]);
    renderProviderList();
    populateReportProviders();
    $("report-from").value = bogotaDate();
    $("report-to").value = bogotaDate();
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
          <h3>${escapeHTML(provider.company)} · @${escapeHTML(provider.username)}</h3>
          ${renderCustomFields(provider.fields)}
          <p class="meta">Cuenta creada ${escapeHTML((provider.createdAt ?? "").slice(0, 10))}</p>
        </article>
      `).join("")
    : '<div class="empty">Todavía no hay proveedores.</div>';
}

function populateReportProviders() {
  const select = $("report-providers");
  select.replaceChildren();
  providers.forEach((provider) => {
    select.add(new Option(`${provider.company} · @${provider.username}`, provider.id));
  });
}

async function createProvider(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const status = $("admin-create-status");
  const button = form.querySelector("button");
  const username = $("new-username").value.trim().toLowerCase();
  const company = $("new-company").value.trim();
  const password = $("new-password").value;
  if (!/^[a-z0-9._-]{3,60}$/.test(username)) {
    setStatus(status, "El usuario debe tener 3–60 caracteres: letras sin acento, números, punto, guion o guion bajo.", "error");
    return;
  }
  if (password.length < 10) {
    setStatus(status, "La contraseña debe tener al menos 10 caracteres.", "error");
    return;
  }
  button.disabled = true;
  setStatus(status, "Creando cuenta…");
  try {
    const fields = parseCustomFields($("new-fields").value);
    const passwordRecord = await hashPassword(password);
    const newProvider = {
      id: crypto.randomUUID(),
      username,
      company,
      fields,
      password: passwordRecord,
      createdAt: new Date().toISOString(),
    };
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
    setStatus(status, `Cuenta @${username} creada.`, "success");
  } catch (error) {
    setStatus(status, error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function statusLabel(status) {
  if (status === "completed") return "Cumplió";
  if (status === "not_completed") return "No cumplió";
  return "Pendiente";
}

function renderReport(report) {
  const { totals } = report;
  const providerSummary = report.rows.length
    ? report.rows.map((row) => `
      <section class="report-provider">
        <h3>${escapeHTML(row.provider.company)} · @${escapeHTML(row.provider.username)}</h3>
        ${renderCustomFields(row.provider.fields)}
        <div class="report-summary">
          <div class="metric"><b>${formatPercentage(row.percentage)}</b><span>Cumplimiento evaluado</span></div>
          <div class="metric"><b>${row.completed}</b><span>Cumplidas</span></div>
          <div class="metric"><b>${row.notCompleted}</b><span>No cumplidas</span></div>
          <div class="metric"><b>${row.pending}</b><span>Pendientes</span></div>
          <div class="metric"><b>${row.total}</b><span>Total en el rango</span></div>
        </div>
        <div class="table-wrap">
          <table><thead><tr><th>Fecha y hora</th><th>Orden de compra</th><th>Título</th><th>Descripción</th><th>Resultado</th><th>Observaciones</th></tr></thead>
            <tbody>${row.appointments.map((appointment) => `
              <tr><td>${escapeHTML(formatDateTime(appointment.date, appointment.time))}</td><td>${escapeHTML(appointment.purchaseOrder)}</td><td>${escapeHTML(appointment.title || "—")}</td><td>${escapeHTML(appointment.description || "—")}</td><td>${escapeHTML(statusLabel(appointment.status))}</td><td>${escapeHTML(appointment.observations || "—")}</td></tr>
            `).join("")}</tbody>
          </table>
        </div>
      </section>
    `).join("")
    : '<div class="empty">No hay citas para los filtros seleccionados.</div>';
  $("report-output").innerHTML = `
    <h2>Informe de cumplimiento</h2>
    <p><b>Periodo:</b> ${escapeHTML(report.from)} a ${escapeHTML(report.to)} · <b>Zona horaria:</b> Colombia</p>
    <div class="report-summary">
      <div class="metric"><b>${formatPercentage(totals.percentage)}</b><span>Cumplimiento general de citas evaluadas</span></div>
      <div class="metric"><b>${totals.completed}</b><span>Citas cumplidas</span></div>
      <div class="metric"><b>${totals.notCompleted}</b><span>Citas no cumplidas</span></div>
      <div class="metric"><b>${totals.pending}</b><span>Pendientes (excluidas del porcentaje)</span></div>
      <div class="metric"><b>${totals.appointments}</b><span>Total de citas</span></div>
      <div class="metric"><b>${report.rows.length}</b><span>Proveedores con citas</span></div>
    </div>
    ${providerSummary}
    <p class="meta">Cálculo: citas cumplidas ÷ (cumplidas + no cumplidas) × 100. Las citas pendientes se muestran por separado y no cuentan en el porcentaje.</p>
  `;
}

async function generateReport(event) {
  event.preventDefault();
  const from = $("report-from").value;
  const to = $("report-to").value;
  if (!from || !to || from > to) {
    setStatus($("report-status"), "Selecciona un rango de fechas válido.", "error");
    return;
  }
  const providerIds = new Set([...$("report-providers").selectedOptions].map((option) => option.value));
  const button = $("report-form").querySelector("button");
  button.disabled = true;
  setStatus($("report-status"), "Actualizando datos y generando informe…");
  try {
    [providers, appointments] = await Promise.all([readProviders(), readAppointments()]);
    const report = getComplianceReport(appointments, providers, from, to, providerIds);
    renderReport(report);
    setStatus($("report-status"), "Informe generado con los datos actuales del repositorio.", "success");
  } catch (error) {
    setStatus($("report-status"), error.message, "error");
  } finally {
    button.disabled = false;
  }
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
    $("agenda-arrived").addEventListener("submit", submitEvaluation);
    $("agenda-refresh").addEventListener("click", async () => {
      try {
        appointments = sortAppointments(await readAppointments());
        renderAgenda();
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
    $("booking-date").addEventListener("change", refreshAvailableTimes);
    $("booking-form").addEventListener("submit", createBooking);
  }
  if (page === "admin") {
    $("admin-login").addEventListener("submit", submitAdminLogin);
    $("admin-logout").addEventListener("click", logoutAdmin);
    $("provider-create").addEventListener("submit", createProvider);
    $("report-form").addEventListener("submit", generateReport);
    $("report-print").addEventListener("click", () => window.print());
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
