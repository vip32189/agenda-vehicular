const encoder = new TextEncoder();

// Excel workbooks are ZIP files containing XML; build the small package directly to avoid runtime dependencies.
function xmlEscape(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
    })[character]);
}

function columnName(index) {
  let name = "";
  let value = index + 1;
  while (value > 0) {
    value -= 1;
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26);
  }
  return name;
}

function worksheetXml(rows) {
  const lastCell = `${columnName(Math.max(0, ...rows.map((row) => row.length - 1)))}${rows.length}`;
  const sheetRows = rows.map((row, rowIndex) => `
    <row r="${rowIndex + 1}">${row.map((value, columnIndex) => {
    const ref = `${columnName(columnIndex)}${rowIndex + 1}`;
    if (typeof value === "number" && Number.isFinite(value)) {
      return `<c r="${ref}"><v>${value}</v></c>`;
    }
    // Inline strings keep the workbook self-contained without a sharedStrings.xml file.
    const text = String(value ?? "");
    const preserve = text !== text.trim() ? ' xml:space="preserve"' : "";
    return `<c r="${ref}" t="inlineStr"><is><t${preserve}>${xmlEscape(text)}</t></is></c>`;
  }).join("")}</row>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastCell}"/><sheetData>${sheetRows}</sheetData></worksheet>`;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function write16(view, offset, value) {
  view.setUint16(offset, value, true);
}

function write32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}

function joinBytes(parts) {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function zipStored(files) {
  // Write each XLSX entry and its central-directory record with ZIP's uncompressed storage mode.
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name);
    const dataBytes = encoder.encode(content);
    const crc = crc32(dataBytes);
    const localHeader = new Uint8Array(30);
    const localView = new DataView(localHeader.buffer);
    write32(localView, 0, 0x04034b50);
    write16(localView, 4, 20);
    write16(localView, 6, 0x0800);
    write16(localView, 8, 0);
    write16(localView, 10, 0);
    write16(localView, 12, 0x0021);
    write32(localView, 14, crc);
    write32(localView, 18, dataBytes.length);
    write32(localView, 22, dataBytes.length);
    write16(localView, 26, nameBytes.length);
    write16(localView, 28, 0);
    localParts.push(localHeader, nameBytes, dataBytes);

    const centralHeader = new Uint8Array(46);
    const centralView = new DataView(centralHeader.buffer);
    write32(centralView, 0, 0x02014b50);
    write16(centralView, 4, 20);
    write16(centralView, 6, 20);
    write16(centralView, 8, 0x0800);
    write16(centralView, 10, 0);
    write16(centralView, 12, 0);
    write16(centralView, 14, 0x0021);
    write32(centralView, 16, crc);
    write32(centralView, 20, dataBytes.length);
    write32(centralView, 24, dataBytes.length);
    write16(centralView, 28, nameBytes.length);
    write16(centralView, 30, 0);
    write16(centralView, 32, 0);
    write16(centralView, 34, 0);
    write16(centralView, 36, 0);
    write32(centralView, 38, 0);
    write32(centralView, 42, localOffset);
    centralParts.push(centralHeader, nameBytes);
    localOffset += localHeader.length + nameBytes.length + dataBytes.length;
  }
  const centralDirectory = joinBytes(centralParts);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  write32(endView, 0, 0x06054b50);
  write16(endView, 4, 0);
  write16(endView, 6, 0);
  write16(endView, 8, files.length);
  write16(endView, 10, files.length);
  write32(endView, 12, centralDirectory.length);
  write32(endView, 16, localOffset);
  write16(endView, 20, 0);
  return joinBytes([...localParts, centralDirectory, end]);
}

function reportRows(report) {
  // Keep evaluated percentages numeric; explicitly label providers with no evaluated appointments.
  const summary = [
    ["Empresa", "Usuario", "Citas totales", "Cumplidas", "No cumplidas", "Pendientes", "Canceladas", "Cumplimiento evaluado (%)"],
    ["TOTAL GENERAL", "", report.totals.appointments, report.totals.completed, report.totals.notCompleted, report.totals.pending, report.totals.cancelled ?? 0, report.totals.percentage ?? "Sin datos evaluados"],
    ...report.rows.map((row) => [
      row.provider.company,
      row.provider.username,
      row.total,
      row.completed,
      row.notCompleted,
      row.pending,
      row.cancelled ?? 0,
      row.percentage ?? "Sin datos evaluados",
    ]),
  ];
  const appointments = [
    ["Empresa", "Usuario", "Fecha", "Hora", "Bodega", "Orden de compra", "Descripción del material", "Código del material", "Cantidad del material", "Placa del vehículo", "Título", "Descripción de la llegada", "Resultado", "Apreciaciones"],
    ...report.rows.flatMap((row) => row.appointments.map((appointment) => [
      row.provider.company,
      row.provider.username,
      appointment.date,
      appointment.time,
      appointment.warehouseName,
      appointment.purchaseOrder,
      (Array.isArray(appointment.materials) && appointment.materials.length
        ? appointment.materials.map((material) => material.description).join("\n")
        : appointment.material) ?? "",
      (Array.isArray(appointment.materials) && appointment.materials.length
        ? appointment.materials.map((material) => material.code).join("\n")
        : ""),
      (Array.isArray(appointment.materials) && appointment.materials.length
        ? appointment.materials.map((material) => material.quantity).join("\n")
        : appointment.quantity) ?? "",
      appointment.vehiclePlate,
      appointment.title,
      appointment.description,
      appointment.status === "completed" ? "Cumplió"
        : appointment.status === "not_completed" ? "No llegó / No cumplió"
          : appointment.status === "cancelled" ? "Cancelada" : "Pendiente",
      appointment.observations,
    ])),
  ];
  return { summary, appointments };
}

export function createReportXlsx(report) {
  const rows = reportRows(report);
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Resumen" sheetId="1" r:id="rId1"/><sheet name="Citas" sheetId="2" r:id="rId2"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`],
    ["xl/worksheets/sheet1.xml", worksheetXml(rows.summary)],
    ["xl/worksheets/sheet2.xml", worksheetXml(rows.appointments)],
  ];
  return zipStored(files);
}
