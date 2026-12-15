export const TIME_ZONE = "America/Bogota";
export const SLOT_TIMES = Array.from({ length: 7 }, (_, index) =>
  `${String(6 + index * 2).padStart(2, "0")}:00`,
);

export function normalizeGitHubToken(value) {
  const entered = value.trim();
  const suffix = entered.startsWith("github_pat_")
    ? entered.slice("github_pat_".length)
    : entered;
  if (!suffix) throw new Error("Escribe el resto de la Clave Larga.");
  return `github_pat_${suffix}`;
}

export function bogotaDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function addDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function isSunday(dateString) {
  return new Date(`${dateString}T00:00:00Z`).getUTCDay() === 0;
}

function isValidDateString(dateString) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return false;
  const date = new Date(`${dateString}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === dateString;
}

export function firstBookableDate(now = new Date()) {
  return addDays(bogotaDate(now), 7);
}

export function isBookableDate(dateString, now = new Date()) {
  return isValidDateString(dateString)
    && dateString >= firstBookableDate(now)
    && !isSunday(dateString);
}

// Compare the appointment with the current time in Colombia, regardless of the browser's timezone.
export function isAppointmentDue(appointment, now = new Date()) {
  if (!isValidDateString(appointment.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(appointment.time)) {
    return false;
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const currentDateTime = `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
  return `${appointment.date}T${appointment.time}` <= currentDateTime;
}

export function isAppointmentInTodayWindow(appointment, now = new Date()) {
  if (!isValidDateString(appointment.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(appointment.time)) {
    return false;
  }
  if (appointment.date !== bogotaDate(now)) return false;
  // Keep the appointment in today's highlighted panel until exactly two hours after its scheduled time.
  const graceEnd = new Date(`${appointment.date}T${appointment.time}:00-05:00`).getTime() + 2 * 60 * 60 * 1000;
  return now.getTime() < graceEnd;
}

export function hasAppointmentGraceEnded(appointment, now = new Date()) {
  if (!isValidDateString(appointment.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(appointment.time)) {
    return false;
  }
  const graceEnd = new Date(`${appointment.date}T${appointment.time}:00-05:00`).getTime() + 2 * 60 * 60 * 1000;
  return now.getTime() >= graceEnd;
}

export function canCancelAppointment(appointment, now = new Date()) {
  if (!isValidDateString(appointment.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(appointment.time)) {
    return false;
  }
  if (appointment.status !== "pending") return false;
  // Use elapsed hours, not calendar-day boundaries, so cancellation always requires a full 24 hours.
  const appointmentTime = new Date(`${appointment.date}T${appointment.time}:00-05:00`).getTime();
  return appointmentTime - now.getTime() >= 24 * 60 * 60 * 1000;
}

export function isWarehouseSlotAvailable(appointments, warehouseId, date, time) {
  return !appointments.some((appointment) =>
    appointment.warehouseId === warehouseId
    && appointment.date === date
    && appointment.time === time
    && appointment.status !== "cancelled",
  );
}

export function formatTime12Hour(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) return time;
  const hours = Number(match[1]);
  const displayHour = hours % 12 || 12;
  const period = hours < 12 ? "a. m." : "p. m.";
  return `${displayHour}:${match[2]} ${period}`;
}

export function sortAppointments(appointments) {
  return [...appointments].sort((a, b) =>
    a.date.localeCompare(b.date) || a.time.localeCompare(b.time),
  );
}

export function getComplianceReport(appointments, providers, from, to, providerIds) {
  const providerMap = new Map(providers.map((provider) => [provider.id, provider]));
  const selected = appointments.filter((appointment) =>
    appointment.date >= from
    && appointment.date <= to
    && (!providerIds.size || providerIds.has(appointment.providerId)),
  );
  // Keep selected providers with no matching appointments so reports can show that they have no evaluated data.
  const includedProviderIds = new Set([
    ...selected.map((appointment) => appointment.providerId),
    ...providers
      .filter((provider) => !providerIds.size || providerIds.has(provider.id))
      .map((provider) => provider.id),
  ]);
  const rows = [...includedProviderIds]
    .map((providerId) => {
      const providerAppointments = selected.filter((item) => item.providerId === providerId);
      // Pending appointments are not failures and must not affect the compliance percentage.
      const completed = providerAppointments.filter((item) => item.status === "completed").length;
      const notCompleted = providerAppointments.filter((item) => item.status === "not_completed").length;
      const cancelled = providerAppointments.filter((item) => item.status === "cancelled").length;
      const pending = providerAppointments.length - completed - notCompleted - cancelled;
      const evaluated = completed + notCompleted;
      return {
        provider: providerMap.get(providerId) ?? {
          id: providerId,
          username: providerAppointments[0]?.providerUsername ?? "Proveedor eliminado",
          company: providerAppointments[0]?.company ?? "",
          fields: providerAppointments[0]?.providerFields ?? [],
        },
        total: providerAppointments.length,
        completed,
        notCompleted,
        pending,
        cancelled,
        percentage: evaluated ? (completed / evaluated) * 100 : null,
        appointments: sortAppointments(providerAppointments),
      };
    })
    .sort((a, b) => a.provider.company.localeCompare(b.provider.company)
      || a.provider.username.localeCompare(b.provider.username));
  const totalCompleted = rows.reduce((total, row) => total + row.completed, 0);
  const totalNotCompleted = rows.reduce((total, row) => total + row.notCompleted, 0);
  const totalPending = rows.reduce((total, row) => total + row.pending, 0);
  const totalCancelled = rows.reduce((total, row) => total + row.cancelled, 0);
  const evaluatedTotal = totalCompleted + totalNotCompleted;
  return {
    from,
    to,
    rows,
    totals: {
      appointments: totalCompleted + totalNotCompleted + totalPending + totalCancelled,
      completed: totalCompleted,
      notCompleted: totalNotCompleted,
      pending: totalPending,
      cancelled: totalCancelled,
      percentage: evaluatedTotal ? (totalCompleted / evaluatedTotal) * 100 : null,
    },
  };
}

export function formatPercentage(value) {
  return value === null ? "Sin datos evaluados" : `${value.toFixed(1)}%`;
}
