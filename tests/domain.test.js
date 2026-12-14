import test from "node:test";
import assert from "node:assert/strict";
import {
  SLOT_TIMES,
  addDays,
  firstBookableDate,
  formatTime12Hour,
  getComplianceReport,
  isAppointmentDue,
  isBookableDate,
  isSunday,
  normalizeGitHubToken,
} from "../domain.js";

test("the system adds the GitHub token prefix to the entered suffix", () => {
  assert.equal(normalizeGitHubToken("  a1b2c3  "), "github_pat_a1b2c3");
  assert.equal(normalizeGitHubToken("github_pat_a1b2c3"), "github_pat_a1b2c3");
  assert.throws(() => normalizeGitHubToken("  "), /resto de la Clave Larga/);
});

test("booking starts seven Colombia calendar days ahead and excludes Sundays", () => {
  const now = new Date("2026-12-14T17:00:00.000Z");
  assert.equal(firstBookableDate(now), "2026-12-21");
  assert.equal(isBookableDate("2026-12-21", now), true);
  assert.equal(isBookableDate("2027-01-03", now), false);
  assert.equal(isBookableDate("2026-02-31", now), false);
  assert.equal(isBookableDate("2026-12-19", now), false);
  assert.equal(isSunday("2026-12-20"), true);
});

test("available slots are every two hours from 06:00 through 18:00", () => {
  assert.deepEqual(SLOT_TIMES, [
    "06:00", "08:00", "10:00", "12:00", "14:00", "16:00", "18:00",
  ]);
});

test("times display in Spanish 12-hour format including noon and midnight", () => {
  assert.equal(formatTime12Hour("06:00"), "6:00 a. m.");
  assert.equal(formatTime12Hour("12:00"), "12:00 p. m.");
  assert.equal(formatTime12Hour("18:00"), "6:00 p. m.");
  assert.equal(formatTime12Hour("00:00"), "12:00 a. m.");
  assert.equal(formatTime12Hour("invalid"), "invalid");
});

test("appointments become evaluable at their scheduled minute in Colombia time", () => {
  const appointment = { date: "2026-12-21", time: "12:00" };
  assert.equal(isAppointmentDue(appointment, new Date("2026-12-21T16:59:59.999Z")), false);
  assert.equal(isAppointmentDue(appointment, new Date("2026-12-21T17:00:00.000Z")), true);
  assert.equal(isAppointmentDue(appointment, new Date("2026-12-21T17:00:00.001Z")), true);
  assert.equal(isAppointmentDue(appointment, new Date("2026-12-22T04:59:00.000Z")), true);
  assert.equal(isAppointmentDue({ ...appointment, date: "invalid" }, new Date()), false);
});

test("compliance excludes pending appointments from provider and overall percentages", () => {
  const report = getComplianceReport(
    [
      { providerId: "p1", date: "2026-12-21", time: "08:00", status: "completed" },
      { providerId: "p1", date: "2026-12-22", time: "08:00", status: "not_completed" },
      { providerId: "p1", date: "2026-12-23", time: "08:00", status: "pending" },
    ],
    [{ id: "p1", username: "ana", company: "Empresa" }],
    "2026-12-21",
    "2026-12-23",
    new Set(),
  );
  assert.equal(report.rows[0].percentage, 50);
  assert.equal(report.rows[0].pending, 1);
  assert.equal(report.totals.percentage, 50);
  assert.equal(report.totals.appointments, 3);
});

test("compliance report includes selected providers with no appointments", () => {
  const report = getComplianceReport(
    [],
    [
      { id: "p1", username: "ana", company: "Empresa A" },
      { id: "p2", username: "luis", company: "Empresa B" },
    ],
    "2026-12-21",
    "2026-12-23",
    new Set(["p2"]),
  );
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].provider.id, "p2");
  assert.equal(report.rows[0].total, 0);
  assert.equal(report.rows[0].percentage, null);
});

test("date addition operates on calendar dates", () => {
  assert.equal(addDays("2026-12-28", 7), "2027-01-04");
});
