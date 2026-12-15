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
    const clean = h.replace(/['"]/g, '').trim();
    if (clean.includes('admission') && (clean.includes('no') || clean.includes('num') || clean.includes('id'))) {
      return 'admissionNumber';
    }
    if (clean.includes('admission') && clean.includes('date')) return 'admissionDate';
    if (clean.includes('student') && (clean.includes('code') || clean === 'student id')) {
      return 'studentCode';
    }
    if (clean.includes('father')) return 'fatherName';
    if (clean.includes('mother')) return 'motherName';
    if (clean.includes('whatsapp')) return 'whatsappNumber';
    if (clean.includes('alternate') || clean.includes('alt mobile') || clean.includes('alt phone')) {
      return 'alternateMobile';
    }
    if (clean.includes('emergency')) return 'emergencyContact';
    if ((clean.includes('guardian') || clean.includes('parent')) && clean.includes('name')) {
      return 'guardianName';
    }
    if (clean.includes('guardian') || clean.includes('parent')) return 'guardianContact';
    if (clean.includes('name') && !clean.includes('class')) return 'fullName';
    if (clean.includes('roll')) return 'rollNumber';
    if (clean.includes('class')) return 'className';
    if (clean.includes('div') || clean.includes('section')) return 'divisionName';
    if (clean.includes('email')) return 'email';
    if (clean.includes('gender')) return 'gender';
    if (clean.includes('blood')) return 'bloodGroup';
    if (clean.includes('birth') || clean === 'dob') return 'dateOfBirth';
    if (clean.includes('pin') || clean.includes('postal') || clean.includes('zip')) return 'pinCode';
    if (clean.includes('city')) return 'city';
    if (clean.includes('state')) return 'state';
    if (clean.includes('address')) return 'address';
    if (clean.includes('status')) return 'status';
    if (clean.includes('phone') || clean.includes('mobile')) return 'phone';
    return clean;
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
