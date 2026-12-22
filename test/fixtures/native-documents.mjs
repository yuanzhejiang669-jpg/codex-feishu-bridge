import { zipSync, strToU8 } from "fflate";

// These fixtures have real text layers. A malformed PDF or a ZIP signature
// alone would also pass a no-extraction test against the previous reader.
export function pdf(chart = "", marker = "PDF_MARKER") {
  const stream = "BT /F1 12 Tf 20 50 Td (" + marker + ") Tj ET\n" + chart;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let data = "%PDF-1.4\n";
  const offsets = [];
  for (const obj of objects) {
    offsets.push(String(data.length).padStart(10, "0") + " 00000 n \n");
    data += offsets.length + " 0 obj\n" + obj + "\nendobj\n";
  }
  return Buffer.from(data + "xref\n0 6\n0000000000 65535 f \n" + offsets.join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + data.length + "\n%%EOF");
}

export function workbook(marker) {
  return Buffer.from(zipSync({
    "xl/sharedStrings.xml": strToU8("<sst><si><t>" + marker + "</t></si></sst>"),
    "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'),
  }));
}
