import ExcelJS from 'exceljs';

/**
 * M361 «تصدير كل البيانات إلى Excel»: the workbook itself. A sheet is its Arabic headers and one row per record;
 * everything else (right-to-left, the frozen header row, real dates and numbers, text cells for phones) is decided
 * here once for every sheet.
 */
export type CellValue = string | number | Date | boolean | null | undefined;
/** `text` cells stay text whatever they look like (a phone keeps its + and its zeros). */
export type ColumnKind = 'text' | 'number' | 'money' | 'date' | 'datetime';
export type SheetColumn = { header: string; kind?: ColumnKind; width?: number };
export type SheetSpec = { name: string; columns: SheetColumn[]; rows: CellValue[][] };

const RIYADH_MS = 3 * 60 * 60_000;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** The hub's own stamps: UTC `Y-m-d H:i:s`. */
const HUB_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/;
/** Excel refuses a longer cell. */
const CELL_MAX = 32_000;
const FORMATS: Record<ColumnKind, string> = { text: '@', number: '0', money: '#,##0.00', date: 'yyyy-mm-dd', datetime: 'yyyy-mm-dd hh:mm' };
const WIDTHS: Record<ColumnKind, number> = { text: 24, number: 12, money: 14, date: 14, datetime: 19 };

/**
 * A moment as an Excel date in Riyadh's wall time (a sheet has no time zones). A calendar day stays that day.
 * What cannot be read as a date is given back as the text it was, never dropped.
 */
export function when(value: unknown): Date | string | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? new Date(value + RIYADH_MS) : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.startsWith('0000-00-00')) return null;
  if (DAY_ONLY.test(text)) return new Date(`${text}T00:00:00Z`);
  const ms = Date.parse(HUB_TIME.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  return Number.isNaN(ms) ? text : new Date(ms + RIYADH_MS);
}

export const yesNo = (value: unknown): string => (value === true || value === 1 ? 'نعم' : 'لا');

/** Excel's rules for a sheet name: 31 characters, none of `\ / ? * [ ] :`, and no two alike. */
function sheetName(wanted: string, taken: Set<string>): string {
  const clean = wanted.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').replace(/^'+|'+$/g, '').trim() || 'بيانات';
  let name = clean.slice(0, 31).trim();
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${clean.slice(0, 31 - String(n).length - 1).trim()} ${n}`;
  taken.add(name.toLowerCase());
  return name;
}

function cell(value: CellValue, kind: ColumnKind): string | number | Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return yesNo(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') return Number.isFinite(value) ? (kind === 'text' ? String(value) : value) : null;
  return value.length > CELL_MAX ? `${value.slice(0, CELL_MAX)}…` : value;
}

export async function buildWorkbook(sheets: SheetSpec[], now = new Date()): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Investors Club';
  workbook.created = now;
  const taken = new Set<string>();
  for (const spec of sheets) {
    const sheet = workbook.addWorksheet(sheetName(spec.name, taken), { views: [{ state: 'frozen', ySplit: 1, rightToLeft: true }] });
    sheet.columns = spec.columns.map((column) => {
      const kind = column.kind ?? 'text';
      return { header: column.header, width: column.width ?? Math.max(WIDTHS[kind], Math.min(40, column.header.length + 4)), style: { numFmt: FORMATS[kind], alignment: { vertical: 'top', wrapText: false } } };
    });
    for (const row of spec.rows) sheet.addRow(spec.columns.map((column, index) => cell(row[index], column.kind ?? 'text')));
    const head = sheet.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14233C' } };
    head.alignment = { vertical: 'middle', horizontal: 'center' };
    head.height = 22;
    // The header cells are words, whatever the column holds below them.
    head.eachCell((headCell) => {
      headCell.numFmt = '@';
    });
    if (spec.columns.length) sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: spec.columns.length } };
  }
  return Buffer.from((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
}
