import { getBookingLeadCategory, getBookingLeadDays } from "./domain.js?v=2";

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

function displayLines(value, width) {
  const text = String(value ?? "");
  const charactersPerLine = Math.max(8, Math.floor(width * 1.05));
  return text.split("\n").reduce((total, line) => {
    const lineLength = Math.max(1, [...line].length);
    return total + Math.max(1, Math.ceil(lineLength / charactersPerLine));
  }, 0);
}

function worksheetXml(rows, { widths = [], headerRows = [1], titleRows = [], darkHeaderRows = [], darkHeaderPredicate = null, autoFilterHeaderRow = null, autoFilterRef = null, merges = [], freezeRows = autoFilterHeaderRow ?? 1, rowHeight = null } = {}) {
  const maxColumns = Math.max(1, ...rows.map((row) => row.length));
  const maxRow = Math.max(1, rows.length);
  const lastCell = `${columnName(maxColumns - 1)}${maxRow}`;
  const columns = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${Number(width).toFixed(2)}" customWidth="1"/>`).join("");
  const sheetRows = rows.map((row, rowIndex) => {
    const rowNumber = rowIndex + 1;
    const isDarkHeader = darkHeaderRows.includes(rowNumber) || darkHeaderPredicate?.(row, rowNumber);
    const style = titleRows.includes(rowNumber) ? 3 : isDarkHeader ? 4 : headerRows.includes(rowNumber) ? 2 : 1;
    const height = rowHeight ? ` ht="${rowHeight(row, rowNumber).toFixed(2)}" customHeight="1"` : "";
    const cells = row.map((value, columnIndex) => {
      const ref = `${columnName(columnIndex)}${rowNumber}`;
      if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
      const text = String(value ?? "");
      const preserve = text !== text.trim() ? ' xml:space="preserve"' : "";
      return `<c r="${ref}" s="${style}" t="inlineStr"><is><t${preserve}>${xmlEscape(text)}</t></is></c>`;
    }).join("");
    return `<row r="${rowNumber}"${height}>${cells}</row>`;
  }).join("");
  const resolvedFilter = typeof autoFilterRef === "function" ? autoFilterRef(maxRow) : autoFilterRef;
  const filter = autoFilterHeaderRow ? `<autoFilter ref="${resolvedFilter ?? `A${autoFilterHeaderRow}:${columnName(maxColumns - 1)}${maxRow}`}"/>` : "";
  const mergeXml = merges.length ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : "";
  const pane = `<pane ySplit="${freezeRows}.0" topLeftCell="A${freezeRows + 1}" activePane="bottomLeft" state="frozen"/>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastCell}"/><sheetViews><sheetView workbookViewId="0">${pane}<selection activeCell="A${freezeRows + 1}" sqref="A${freezeRows + 1}" pane="bottomLeft"/></sheetView></sheetViews><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><cols>${columns}</cols><sheetData>${sheetRows}</sheetData>${filter}${mergeXml}<printOptions horizontalCentered="1"/><pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.0" footer="0.0"/><pageSetup orientation="landscape"/></worksheet>`;
}
function summaryHeight(row, rowNumber) {
  if (rowNumber === 1) return 30.75;
  if ([2,3,4,8,9,10,11,12,13,14,16].includes(rowNumber)) return 22.5;
  if ([5,17].includes(rowNumber)) return 18;
  if ([6,7,18,19].includes(rowNumber)) return 31.5;
  if (rowNumber === 15) return 37.5;
  if (rowNumber === 54 || (row[0] === "Empresa" && row[2] === "ID proveedor")) return 25.5;
  if (rowNumber >= 53) return 15.75;
  if (rowNumber >= 20 && rowNumber <= 52) return row.some((value) => String(value ?? "").includes("\n")) ? 37.5 : 22.5;
  return 22.5;
}
function appointmentHeight(_row, rowNumber) { return [31.5,31.5,31.5,33.75,30.75][rowNumber - 1] ?? 15.75; }
function registerHeight(_row, rowNumber) { return [30,22.5,22.5,22.5,18,31.5,33,29.25,30,31.5][rowNumber - 1] ?? 15.75; }
function providerHeight(_row, rowNumber) { return rowNumber === 1 ? 31.5 : rowNumber === 2 ? 29.25 : rowNumber === 33 ? 26.25 : rowNumber === 34 ? 33 : 37.5; }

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

function appointmentMaterials(appointment) {
  if (Array.isArray(appointment.materials) && appointment.materials.length) {
    return appointment.materials;
  }
  if (appointment.material || appointment.quantity) {
    return [{ description: appointment.material ?? "", code: "", quantity: appointment.quantity ?? "" }];
  }
  return [{ description: "", code: "", quantity: "" }];
}

function customFieldsText(fields = []) {
  return fields.map((field) => `${field.name ?? ""}: ${field.value ?? ""}`).join("\n");
}

function bookingLeadDays(appointment) {
  if (Number.isInteger(appointment.leadTimeDays)) return appointment.leadTimeDays;
  return appointment.createdAt
    ? getBookingLeadDays(appointment.date, new Date(appointment.createdAt))
    : null;
}

function leadTimeLabel(days) {
  const category = getBookingLeadCategory(days);
  if (category === "excellent") return "Excelente";
  if (category === "poor") return "Baja";
  if (category === "very_poor") return "Muy baja";
  return "No registrada";
}

function appointmentStatusLabel(status) {
  if (status === "completed") return "Cumplió";
  if (status === "not_completed") return "No cumplió";
  if (status === "advanced") return "Adelantada";
  if (status === "late") return "Atrasada";
  if (status === "cancelled") return "Cancelada";
  return "Pendiente";
}

function additionalAppointmentData(appointment) {
  const knownFields = new Set([
    "id", "providerId", "providerUsername", "company", "providerFields",
    "warehouseId", "warehouseName", "warehouseInfo", "purchaseOrder",
    "title", "description", "materials", "material", "quantity", "vehiclePlate",
    "date", "time", "status", "observations", "advancedDescription",
    "leadTimeDays", "leadTimeCategory", "createdAt", "evaluatedAt", "cancelledAt",
  ]);
  const extra = Object.fromEntries(Object.entries(appointment).filter(([key]) =>
    !knownFields.has(key) && !/(password|token|secret|hash)/i.test(key),
  ));
  return Object.keys(extra).length ? JSON.stringify(extra, null, 2) : "";
}

function reportRows(report) {
  const appointmentsWithProvider = report.rows.flatMap((row) =>
    row.appointments.map((appointment) => ({ row, appointment })),
  );
  const leadDays = appointmentsWithProvider
    .map(({ appointment }) => bookingLeadDays(appointment))
    .filter(Number.isInteger);
  const averageLeadDays = leadDays.length
    ? leadDays.reduce((sum, days) => sum + days, 0) / leadDays.length
    : "Sin datos";
  const summary = [
    ["INFORME DE CUMPLIMIENTO · AGENDA VEHICULAR"],
    ["Periodo", report.from, "hasta", report.to],
    ["Zona horaria", "America/Bogota"],
    ["Generado", new Date().toISOString()],
    [],
    ["RESULTADOS GENERALES"],
    ["Indicador", "Cantidad / porcentaje", "Detalle"],
    ["Citas totales", report.totals.appointments, "Incluye todos los estados del periodo."],
    ["Cumplió", report.totals.completed, "Pondera 100% en cumplimiento."],
    ["No cumplió", report.totals.notCompleted, "Pondera 0% en cumplimiento."],
    ["Adelantada", report.totals.advanced, "Cada cita pondera 50%."],
    ["Atrasada", report.totals.late, "Cada cita pondera 50%."],
    ["Pendiente", report.totals.pending, "No se incluye en el porcentaje."],
    ["Cancelada", report.totals.cancelled, "No se incluye en el porcentaje."],
    ["Cumplimiento ponderado", report.totals.percentage ?? "Sin datos evaluados", "(Cumplió + 0.5 × Adelantada + 0.5 × Atrasada) ÷ (Cumplió + No cumplió + Adelantada + Atrasada)."],
    ["Anticipación promedio de reserva (días)", averageLeadDays, "Ver detalle por cita en la hoja Citas."],
    [],
    ["RESUMEN POR PROVEEDOR"],
    ["Empresa", "Usuario", "Citas totales", "Cumplió", "No cumplió", "Adelantada", "Atrasada", "Pendiente", "Cancelada", "Cumplimiento ponderado (%)", "Datos adicionales del proveedor"],
    ...report.rows.map((row) => [
      row.provider.company,
      row.provider.username,
      row.total,
      row.completed,
      row.notCompleted,
      row.advanced,
      row.late,
      row.pending,
      row.cancelled,
      row.percentage ?? "Sin datos evaluados",
      customFieldsText(row.provider.fields),
    ]),
  ];
  const appointments = [
    ["Empresa", "Usuario", "ID proveedor", "Datos adicionales del proveedor", "Imagen proveedor", "ID cita", "Fecha", "Hora", "Anticipación (días)", "Clasificación de anticipación", "Estado", "Orden de compra", "Título", "ID bodega", "Bodega", "Información de bodega", "Placa del vehículo", "Descripción de la llegada", "Cantidad de materiales", "Detalle de materiales", "Descripción del adelanto", "Apreciaciones / evaluación", "Creada", "Evaluada", "Cancelada", "Otros datos de la cita"],
    ...appointmentsWithProvider.map(({ row, appointment }) => {
      const materials = appointmentMaterials(appointment);
      const days = bookingLeadDays(appointment);
      return [
        row.provider.company,
        row.provider.username,
        row.provider.id,
        customFieldsText(appointment.providerFields ?? row.provider.fields),
        row.provider.imagePath,
        appointment.id,
        appointment.date,
        appointment.time,
        days ?? "No registrada",
        leadTimeLabel(days),
        appointmentStatusLabel(appointment.status),
        appointment.purchaseOrder,
        appointment.title,
        appointment.warehouseId,
        appointment.warehouseName,
        appointment.warehouseInfo,
        appointment.vehiclePlate,
        appointment.description,
        Array.isArray(appointment.materials) ? appointment.materials.length : (appointment.material || appointment.quantity ? 1 : 0),
        materials.map((item) => `${item.description ?? ""} [${item.code ?? ""}] × ${item.quantity ?? ""}`).join("\n"),
        appointment.advancedDescription,
        appointment.observations,
        appointment.createdAt,
        appointment.evaluatedAt,
        appointment.cancelledAt,
        additionalAppointmentData(appointment),
      ];
    }),
  ];
  const appointmentRegister = [
    ["INFORME DE CITAS · AGENDA VEHICULAR"],
    ["Periodo", report.from, "hasta", report.to],
    ["Zona horaria", "America/Bogota"],
    ["Total de citas", appointmentsWithProvider.length],
    [],
    ["Empresa", "Usuario", "ID proveedor", "Datos adicionales del proveedor", "Imagen proveedor", "ID cita", "Fecha", "Hora", "Anticipación (días)", "Clasificación de anticipación", "Estado", "Orden de compra", "Título", "ID bodega", "Bodega", "Información de bodega", "Placa del vehículo", "Descripción de la llegada", "Cantidad de materiales", "Detalle de materiales", "Descripción del adelanto", "Apreciaciones / evaluación", "Creada", "Evaluada", "Cancelada", "Otros datos de la cita"],
    ...[...appointmentsWithProvider]
      .sort((left, right) => left.appointment.date.localeCompare(right.appointment.date)
        || left.appointment.time.localeCompare(right.appointment.time)
        || left.row.provider.company.localeCompare(right.row.provider.company))
      .map(({ row, appointment }) => {
        const materialList = appointmentMaterials(appointment);
        const days = bookingLeadDays(appointment);
        return [
          row.provider.company,
          row.provider.username,
          row.provider.id,
          customFieldsText(appointment.providerFields ?? row.provider.fields),
          row.provider.imagePath,
          appointment.id,
          appointment.date,
          appointment.time,
          days ?? "No registrada",
          leadTimeLabel(days),
          appointmentStatusLabel(appointment.status),
          appointment.purchaseOrder,
          appointment.title,
          appointment.warehouseId,
          appointment.warehouseName,
          appointment.warehouseInfo,
          appointment.vehiclePlate,
          appointment.description,
          materialList.length,
          materialList.map((item) => `${item.description ?? ""} [${item.code ?? ""}] × ${item.quantity ?? ""}`).join("\n"),
          appointment.advancedDescription,
          appointment.observations,
          appointment.createdAt,
          appointment.evaluatedAt,
          appointment.cancelledAt,
          additionalAppointmentData(appointment),
        ];
      }),
  ];
  const providers = [
    ["ID proveedor", "Usuario", "Empresa", "Cuenta creada", "Datos adicionales", "Ruta de imagen", "Citas incluidas", "Cumplió", "No cumplió", "Adelantada", "Atrasada", "Pendiente", "Cancelada", "Cumplimiento ponderado (%)"],
    ...report.rows.map((row) => [
      row.provider.id,
      row.provider.username,
      row.provider.company,
      row.provider.createdAt,
      customFieldsText(row.provider.fields),
      row.provider.imagePath,
      row.total,
      row.completed,
      row.notCompleted,
      row.advanced,
      row.late,
      row.pending,
      row.cancelled,
      row.percentage ?? "Sin datos evaluados",
    ]),
  ];
  summary.push([], ...appointmentRegister.slice(5));
  return { summary, appointments, appointmentRegister, providers };
}

export function createReportXlsx(report) {
  const rows = reportRows(report);
  const sheetNames = ["Resumen", "Citas", "Informe citas", "Proveedores"];
  const summaryWidths = [50.14,26,75,22,13,13,13,13,13,28,60,...Array(15).fill(13)];
  const appointmentWidths = [28,22,38,50,59,38,14,13,21,32,24,13,30,38,30,55,20,65,24,70,65,13,28,13,13,65];
  const providerWidths = [38,22,32,28,65,59,18,16,13,13,13,13,13,28,13,...Array(11).fill(13)];
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNames.map((name,index) => `<sheet name="${name}" sheetId="${index+1}" r:id="rId${index+1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetNames.map((_,index) => `<Relationship Id="rId${index+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index+1}.xml"/>`).join("")}<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><color theme="1"/><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="16"/><name val="Calibri"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF17324D"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF102A43"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="medium"><color rgb="FF073763"/></left><right style="medium"><color rgb="FF073763"/></right><top style="medium"><color rgb="FF073763"/></top><bottom style="medium"><color rgb="FF073763"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center" horizontal="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ["xl/worksheets/sheet1.xml", worksheetXml(rows.summary,{widths:summaryWidths,headerRows:[6,7,18,19],titleRows:[1],darkHeaderPredicate:(row) => row[0] === "Empresa" && row[2] === "ID proveedor",merges:["A1:D1","A6:C6","A18:K18"],rowHeight:summaryHeight})],
    ["xl/worksheets/sheet2.xml", worksheetXml(rows.appointments,{widths:appointmentWidths,autoFilterHeaderRow:1,autoFilterRef:(maxRow) => `$A$1:$Z$${maxRow}`,rowHeight:appointmentHeight})],
    ["xl/worksheets/sheet3.xml", worksheetXml(rows.appointmentRegister,{widths:appointmentWidths.map((w,i)=>i===0?37:w),headerRows:[6],titleRows:[1],autoFilterHeaderRow:6,autoFilterRef:(maxRow) => `$A$6:$Z$${maxRow}`,merges:["A1:D1"],freezeRows:6,rowHeight:registerHeight})],
    ["xl/worksheets/sheet4.xml", worksheetXml(rows.providers,{widths:providerWidths,autoFilterHeaderRow:1,autoFilterRef:(maxRow) => `$A$1:$N$${maxRow}`,rowHeight:providerHeight})],
  ];
  return zipStored(files);
}
