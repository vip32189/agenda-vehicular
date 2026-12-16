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
    from: "2026-12-13",
    to: "2026-12-14",
    totals: { appointments: 3, completed: 1, notCompleted: 0, advanced: 1, late: 1, pending: 0, cancelled: 0, percentage: 200 / 3 },
    rows: [
      {
        provider: { id: "p1", company: "Empresa & Hijos", username: "demo01", fields: [{ name: "Contacto", value: "Ana" }], imagePath: "provider-images/logo.webp", createdAt: "2026-01-02T10:00:00.000Z" },
        total: 3,
        completed: 1,
        notCompleted: 0,
        advanced: 1,
        late: 1,
        pending: 0,
        cancelled: 0,
        percentage: 200 / 3,
        appointments: [{
          id: "appointment-1",
          date: "2026-12-14",
          time: "08:00",
          leadTimeDays: 8,
          purchaseOrder: "OC-1",
          vehiclePlate: "ABC123",
          title: "=no es fórmula",
          description: "Entrega",
          providerFields: [{ name: "Contacto", value: "Ana" }],
          warehouseId: "w1",
          warehouseName: "Bodega central",
          warehouseInfo: "Entrada norte",
          materials: [
            { description: "Tornillos", code: "TOR-01", quantity: "20 cajas" },
            { description: "Tuercas", code: "TUE-02", quantity: "10 bolsas" },
          ],
          createdAt: "2026-12-06T15:00:00.000Z",
          loadingBay: "Puerta 2",
          status: "advanced",
          advancedDescription: "Llegó antes de la hora",
          observations: "",
        }, {
          id: "appointment-2",
          date: "2026-12-13",
          time: "10:00",
          purchaseOrder: "OC-LEGACY",
          material: "Material anterior",
          quantity: "3 unidades",
          vehiclePlate: "XYZ789",
          description: "Registro anterior",
          status: "completed",
        }, {
          id: "appointment-3",
          date: "2026-12-14",
          time: "12:00",
          purchaseOrder: "OC-LATE",
          vehiclePlate: "DEF456",
          description: "Entrega tardía",
          status: "late",
          observations: "Llegó después de la ventana",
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
  assert.ok(files.has("xl/styles.xml"));
  assert.match(files.get("xl/workbook.xml"), /name="Resumen"/);
  assert.match(files.get("xl/workbook.xml"), /name="Citas"/);
  assert.match(files.get("xl/workbook.xml"), /name="Informe citas"/);
  assert.match(files.get("xl/workbook.xml"), /name="Proveedores"/);
  assert.doesNotMatch(files.get("xl/workbook.xml"), /Materiales/);
  assert.equal([...files.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).length, 4);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /Empresa &amp; Hijos/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /Anticipación promedio de reserva \(días\)/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /Sin datos evaluados/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<c r="B8" s="1"><v>3<\/v><\/c>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<mergeCell ref="A1:D1"\/>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<mergeCell ref="A6:C6"\/>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<mergeCell ref="A18:K18"\/>/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /ID proveedor/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /appointment-1/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<col min="1" max="1" width="50\.14"/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /<row r="23" ht="25\.50" customHeight="1"><c r="A23" s="4"/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /ID cita/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /Anticipación \(días\)/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="K2" s="1" t="inlineStr"><is><t>Adelantada<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="U2" s="1" t="inlineStr"><is><t>Llegó antes de la hora<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="K4" s="1" t="inlineStr"><is><t>Atrasada<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="M2" s="1" t="inlineStr"><is><t>=no es fórmula<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="Q2" s="1" t="inlineStr"><is><t>ABC123<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<c r="Z2" s="1" t="inlineStr"><is><t>\{\n  &quot;loadingBay&quot;: &quot;Puerta 2&quot;\n\}<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<row r="2" ht="31\.50" customHeight="1">/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<pageSetUpPr fitToPage="1"\/>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<pageSetup orientation="landscape"\/>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<pageMargins left="0\.25" right="0\.25" top="0\.5" bottom="0\.5" header="0\.0" footer="0\.0"\/>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /<autoFilter ref="\$A\$1:\$Z\$4"\/>/);
  assert.match(files.get("xl/worksheets/sheet2.xml"), /state="frozen"/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /INFORME DE CITAS/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /<mergeCell ref="A1:D1"\/>/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /<c r="B2" s="1" t="inlineStr"><is><t>2026-12-13<\/t><\/is><\/c>/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /<c r="B4" s="1"><v>3<\/v><\/c>/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /OC-LEGACY/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /OC-1/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /OC-LATE/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /Llegó antes de la hora/);
  assert.match(files.get("xl/worksheets/sheet3.xml"), /<autoFilter ref="\$A\$6:\$Z\$9"\/>/);
  assert.match(files.get("[Content_Types].xml"), /PartName="\/xl\/worksheets\/sheet4.xml"/);
  assert.match(files.get("xl/_rels/workbook.xml.rels"), /Id="rId3"[^>]+Target="worksheets\/sheet3.xml"/);
  assert.match(files.get("xl/workbook.xml"), /name="Informe citas" sheetId="3" r:id="rId3"/);
  assert.match(files.get("xl/worksheets/sheet4.xml"), /Contacto: Ana/);
  assert.match(files.get("xl/worksheets/sheet4.xml"), /2026-01-02T10:00:00.000Z/);
  assert.match(files.get("xl/worksheets/sheet4.xml"), /provider-images\/logo.webp/);
  assert.match(files.get("xl/worksheets/sheet4.xml"), /<autoFilter ref="\$A\$1:\$N\$3"\/>/);
  assert.match(files.get("xl/styles.xml"), /wrapText="1"/);
  assert.match(files.get("xl/styles.xml"), /FF102A43/);
  assert.match(files.get("xl/styles.xml"), /fontId="1" fillId="3" borderId="1"/);
  assert.match(files.get("xl/styles.xml"), /medium.*FF073763/);
});
