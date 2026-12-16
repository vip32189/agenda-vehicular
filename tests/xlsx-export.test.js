import test from "node:test";
import assert from "node:assert/strict";
import { createReportXlsx } from "../xlsx-export.js";

function unzipStored(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map();
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const dataOffset = offset + 30 + nameLength + extraLength;
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    files.set(name, decoder.decode(bytes.subarray(dataOffset, dataOffset + size)));
    offset = dataOffset + size;
  }
  return files;
}

test("report export creates a valid workbook with summary and appointment sheets", () => {
  const workbook = createReportXlsx({
    totals: { appointments: 2, completed: 1, notCompleted: 0, pending: 1, cancelled: 0, percentage: 100 },
    rows: [
      {
        provider: { company: "Empresa & Hijos", username: "demo01" },
        total: 2,
        completed: 1,
        notCompleted: 0,
        pending: 1,
        cancelled: 0,
        percentage: 100,
        appointments: [{
          date: "2026-12-14",
          time: "08:00",
          purchaseOrder: "OC-1",
          vehiclePlate: "ABC123",
          title: "=no es fórmula",
          description: "Entrega",
          materials: [
            { description: "Tornillos", code: "TOR-01", quantity: "20 cajas" },
            { description: "Tuercas", code: "TUE-02", quantity: "10 bolsas" },
          ],
          status: "pending",
          observations: "",
        }, {
          date: "2026-12-13",
          time: "10:00",
          purchaseOrder: "OC-LEGACY",
          material: "Material anterior",
          quantity: "3 unidades",
          vehiclePlate: "XYZ789",
          description: "Registro anterior",
          status: "completed",
        }],
      },
      {
        provider: { company: "Sin citas", username: "demo02" },
        total: 0,
        completed: 0,
        notCompleted: 0,
        pending: 0,
        cancelled: 0,
        percentage: null,
        appointments: [],
      },
    ],
  });
  assert.equal(new DataView(workbook.buffer).getUint32(0, true), 0x04034b50);
  const files = unzipStored(workbook);
  assert.ok(files.has("[Content_Types].xml"));
  assert.match(files.get("xl/workbook.xml"), /name="Resumen"/);
  assert.match(files.get("xl/workbook.xml"), /name="Citas"/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /Empresa &amp; Hijos/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<t>Sin datos evaluados<\/t>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<v>1<\/v>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<c r="H2"><v>100<\/v><\/c>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<c r="H3"><v>100<\/v><\/c>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<c r="H4" t="inlineStr"><is><t>Sin datos evaluados<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="G2" t="inlineStr"><is><t>Tornillos\nTuercas<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="H2" t="inlineStr"><is><t>TOR-01\nTUE-02<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="I2" t="inlineStr"><is><t>20 cajas\n10 bolsas<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="J2" t="inlineStr"><is><t>ABC123<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="K2" t="inlineStr"><is><t>=no es fórmula<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="G3" t="inlineStr"><is><t>Material anterior<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="H3" t="inlineStr"><is><t><\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="I3" t="inlineStr"><is><t>3 unidades<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /Pendiente/);
});
