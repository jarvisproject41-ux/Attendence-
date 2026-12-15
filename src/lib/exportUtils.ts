import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export function parseCsvText(csvText: string): Array<Record<string, string>> {
  const lines: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && next === '\n') i++;
        row.push(field.trim());
        if (row.some((cell) => cell !== '')) lines.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) lines.push(row);
  }

  if (lines.length < 2) return [];
  const headers = lines[0].map((h) => h.trim().toLowerCase());

  const normalizeKey = (h: string): string => {
    if (h.includes('name') && !h.includes('class') && !h.includes('guardian')) return 'fullName';
    if (h.includes('roll')) return 'rollNumber';
    if (h.includes('class')) return 'className';
    if (h.includes('div') || h.includes('section')) return 'divisionName';
    if (h.includes('email')) return 'email';
    if (h.includes('phone') || h.includes('mobile')) return 'phone';
    if (h.includes('guardian') && h.includes('name')) return 'guardianName';
    if (h.includes('guardian')) return 'guardianContact';
    return h;
  };

  const mappedHeaders = headers.map(normalizeKey);
  return lines.slice(1).map((cells) => {
    const obj: Record<string, string> = {};
    mappedHeaders.forEach((key, idx) => {
      obj[key] = cells[idx] ?? '';
    });
    return obj;
  });
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const escape = (v: string | number) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join(
    '\n'
  );
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadAttendancePdf(params: {
  title: string;
  subtitle: string;
  metrics: Array<{ label: string; value: string | number }>;
  headers: string[];
  rows: Array<Array<string | number>>;
  filename: string;
}) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  doc.setFontSize(16);
  doc.text(params.title, 40, 44);
  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(params.subtitle, 40, 62);

  let x = 40;
  params.metrics.forEach((m) => {
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(m.label, x, 86);
    doc.setFontSize(12);
    doc.setTextColor(17);
    doc.text(String(m.value), x, 100);
    x += 110;
  });

  autoTable(doc, {
    startY: 120,
    head: [params.headers],
    body: params.rows.map((r) => r.map((c) => String(c ?? ''))),
    styles: { fontSize: 8.5, cellPadding: 5 },
    headStyles: { fillColor: [17, 24, 39], textColor: 255 },
  });

  doc.save(params.filename);
}
